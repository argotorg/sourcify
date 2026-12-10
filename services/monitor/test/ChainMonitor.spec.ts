import { expect } from "chai";
import type { SinonFakeTimers, SinonSandbox, SinonSpy } from "sinon";
import sinon from "sinon";
import Monitor from "../src/Monitor";
import type ChainMonitor from "../src/ChainMonitor";
import logger from "../src/logger";
import type { MonitorChain, PassedMonitorConfig } from "../src/types";

// Unit tests of ChainMonitor. All RPC calls are stubbed, so no node runs.

const CHAIN_ID = 1337;
const API_KEY_ENV = "TEST_CHAIN_MONITOR_API_KEY";
const API_KEY = "secret-test-key-1234";

const localChain: MonitorChain = {
  chainId: CHAIN_ID,
  rpc: ["http://localhost:8546"],
  name: "Localhost",
};

// A chain whose RPC has an API key and trace support
const keyedChain: MonitorChain = {
  chainId: CHAIN_ID,
  name: "Keyed",
  rpc: [
    {
      type: "ApiKey",
      url: "https://rpc.example.com/{API_KEY}",
      apiKeyEnvName: API_KEY_ENV,
      traceSupport: "trace_transaction",
    },
  ],
};

const RPC_ERROR = new Error("All RPCs failed or are blocked");

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("ChainMonitor", function () {
  let sandbox: SinonSandbox;
  let clock: SinonFakeTimers;
  let chainLog: Record<"error" | "warn" | "info" | "debug" | "silly", SinonSpy>;
  let monitor: Monitor | undefined;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    clock = sandbox.useFakeTimers();
    chainLog = {
      error: sandbox.spy(),
      warn: sandbox.spy(),
      info: sandbox.spy(),
      debug: sandbox.spy(),
      silly: sandbox.spy(),
    };
    // ChainMonitor logs through logger.child()
    sandbox.stub(logger, "child").returns(chainLog as any);
    sandbox.stub(process, "env").value({
      ...process.env,
      MONITOR_FACTORIES: undefined,
      [API_KEY_ENV]: API_KEY,
    });
  });

  afterEach(() => {
    monitor?.stop();
    monitor = undefined;
    sandbox.restore();
  });

  function createChainMonitor(
    config: PassedMonitorConfig = {},
    chain: MonitorChain = localChain,
  ): ChainMonitor {
    monitor = new Monitor([chain], config);
    return monitor["chainMonitors"][0];
  }

  const retryConfig = {
    chainConfigs: {
      [CHAIN_ID]: { startRetryInterval: 100, startRetryMaxInterval: 300 },
    },
  };

  // Starts at block 5 with a fixed block interval of 1000 ms
  const fixedIntervalConfig = {
    chainConfigs: {
      [CHAIN_ID]: {
        startBlock: 5,
        blockInterval: 1000,
        blockIntervalLowerLimit: 1000,
        blockIntervalUpperLimit: 1000,
      },
    },
  };

  describe("start", () => {
    it("should retry a failed start with a doubling wait up to the limit, and log each failure as an error", async () => {
      const chainMonitor = createChainMonitor(retryConfig);
      const getBlockNumberStub = sandbox
        .stub(chainMonitor.sourcifyChain, "getBlockNumber")
        .rejects(RPC_ERROR);
      getBlockNumberStub.onCall(4).resolves(42);
      const pollBlocksStub = sandbox.stub(chainMonitor as any, "pollBlocks");

      await chainMonitor.start();
      expect(chainMonitor["running"]).to.be.false;
      expect(getBlockNumberStub.callCount).to.equal(1);

      // Waits: 100, 200, 300 (400 is above the limit), 300
      for (const [wait, callsAfter] of [
        [100, 2],
        [200, 3],
        [300, 4],
        [300, 5],
      ]) {
        await clock.tickAsync(wait - 1);
        expect(getBlockNumberStub.callCount).to.equal(callsAfter - 1);
        await clock.tickAsync(1);
        expect(getBlockNumberStub.callCount).to.equal(callsAfter);
      }

      const startErrors = chainLog.error
        .getCalls()
        .filter((call) => call.args[0] === "Error starting ChainMonitor");
      expect(startErrors.map((call) => call.args[1].retryInMs)).to.deep.equal([
        100, 200, 300, 300,
      ]);
      expect(chainLog.warn.called).to.be.false;
      expect(chainMonitor["running"]).to.be.true;
      expect(pollBlocksStub.calledOnce).to.be.true;
      expect(pollBlocksStub.firstCall.args[0]).to.equal(42);
      expect(chainMonitor["startFailures"]).to.equal(0);
    });

    it("should not retry the start after stop", async () => {
      const chainMonitor = createChainMonitor(retryConfig);
      const getBlockNumberStub = sandbox
        .stub(chainMonitor.sourcifyChain, "getBlockNumber")
        .rejects(RPC_ERROR);

      await chainMonitor.start();
      chainMonitor.stop();
      await clock.tickAsync(10_000);
      expect(getBlockNumberStub.callCount).to.equal(1);
    });

    it("should not start polling when stop() is called while the block number is fetched", async () => {
      const chainMonitor = createChainMonitor(retryConfig);
      const blockNumber = deferred<number>();
      sandbox
        .stub(chainMonitor.sourcifyChain, "getBlockNumber")
        .returns(blockNumber.promise);
      const pollBlocksStub = sandbox.stub(chainMonitor as any, "pollBlocks");

      const starting = chainMonitor.start();
      chainMonitor.stop();
      blockNumber.resolve(42);
      await starting;

      expect(chainMonitor["running"]).to.be.false;
      expect(pollBlocksStub.called).to.be.false;
      expect(chainMonitor.listenerCount("new-block")).to.equal(0);
      expect(chainMonitor["blockPauseLogInterval"]).to.be.null;
    });

    it("should not retry when stop() is called while a failing block number fetch is pending", async () => {
      const chainMonitor = createChainMonitor(retryConfig);
      const blockNumber = deferred<number>();
      const getBlockNumberStub = sandbox
        .stub(chainMonitor.sourcifyChain, "getBlockNumber")
        .returns(blockNumber.promise);

      const starting = chainMonitor.start();
      chainMonitor.stop();
      blockNumber.reject(RPC_ERROR);
      await starting;
      await clock.tickAsync(10_000);

      expect(getBlockNumberStub.callCount).to.equal(1);
      expect(chainMonitor["startRetryTimeout"]).to.be.null;
      expect(chainLog.error.called).to.be.false;
    });

    it("should poll only once when stop() and start() are called while the first block number fetch is pending", async () => {
      const chainMonitor = createChainMonitor(retryConfig);
      const first = deferred<number>();
      const second = deferred<number>();
      sandbox
        .stub(chainMonitor.sourcifyChain, "getBlockNumber")
        .onFirstCall()
        .returns(first.promise)
        .onSecondCall()
        .returns(second.promise);
      const pollBlocksStub = sandbox.stub(chainMonitor as any, "pollBlocks");

      const firstStart = chainMonitor.start();
      chainMonitor.stop();
      const secondStart = chainMonitor.start();
      first.resolve(10);
      await firstStart;
      expect(pollBlocksStub.called).to.be.false;

      second.resolve(20);
      await secondStart;
      expect(pollBlocksStub.calledOnce).to.be.true;
      expect(pollBlocksStub.firstCall.args[0]).to.equal(20);
      expect(chainMonitor.listenerCount("new-block")).to.equal(1);
    });

    it("should cancel a pending retry when start() is called during the wait", async () => {
      const chainMonitor = createChainMonitor(retryConfig);
      const getBlockNumberStub = sandbox
        .stub(chainMonitor.sourcifyChain, "getBlockNumber")
        .rejects(RPC_ERROR);

      await chainMonitor.start();
      // An outside start() during the wait that fails too
      await chainMonitor.start();
      expect(getBlockNumberStub.callCount).to.equal(2);

      // No retry timer is left that stop() cannot cancel
      chainMonitor.stop();
      await clock.tickAsync(10_000);
      expect(getBlockNumberStub.callCount).to.equal(2);
    });

    it("should end the old polling loop when the monitor is stopped and started again", async () => {
      const chainMonitor = createChainMonitor(fixedIntervalConfig);
      const getBlockStub = sandbox
        .stub(chainMonitor.sourcifyChain, "getBlock")
        .resolves(null);

      await chainMonitor.start();
      chainMonitor.stop();
      await chainMonitor.start();
      // Each start polls once at once
      expect(getBlockStub.callCount).to.equal(2);

      // One loop polls once per interval. Two loops would poll twice.
      await clock.tickAsync(1000);
      expect(getBlockStub.callCount).to.equal(3);
    });
    it("should drop a block that was in flight during stop() and start(), and continue from the next block", async () => {
      const chainMonitor = createChainMonitor(fixedIntervalConfig);
      const requested: number[] = [];
      const emitted: number[] = [];
      chainMonitor.on("new-block", (block) => emitted.push(block.number));
      const oldBlock6 = deferred<any>();
      sandbox
        .stub(chainMonitor.sourcifyChain, "getBlock")
        .callsFake(async (blockNumber: any) => {
          requested.push(blockNumber);
          // The first request for block 6 is still in flight at the restart
          if (
            blockNumber === 6 &&
            requested.filter((n) => n === 6).length === 1
          )
            return oldBlock6.promise;
          return {
            number: blockNumber,
            transactions: [],
            prefetchedTransactions: [],
          } as any;
        });
      sandbox.stub(chainMonitor as any, "processBlockListener");

      await chainMonitor.start();
      await clock.tickAsync(1000);
      expect(requested).to.deep.equal([5, 6]);

      chainMonitor.stop();
      await chainMonitor.start();
      oldBlock6.resolve({
        number: 6,
        transactions: [],
        prefetchedTransactions: [],
      });
      await clock.tickAsync(0);

      // The new loop asks for block 6 again. The old loop does not emit its block 6.
      expect(requested).to.deep.equal([5, 6, 6]);
      expect(emitted).to.deep.equal([5, 6]);
    });
  });

  describe("factory traces", () => {
    const fakeBlock = (transactions: string[]) =>
      ({ number: 1, transactions, prefetchedTransactions: [] }) as any;

    it("should not fetch traces for a block without transactions", async () => {
      const chainMonitor = createChainMonitor(
        { monitorFactories: true },
        keyedChain,
      );
      expect(chainMonitor.sourcifyChain.traceSupport).to.be.true;
      const checkFactoriesStub = sandbox.stub(
        chainMonitor as any,
        "checkFactoryCreatedAddresses",
      );

      await chainMonitor["processBlockListener"](fakeBlock([]));
      expect(checkFactoriesStub.called).to.be.false;

      await chainMonitor["processBlockListener"](fakeBlock(["0x01"]));
      expect(checkFactoriesStub.calledOnce).to.be.true;
    });
  });

  describe("logs", () => {
    it("should not log the API key of an RPC", async () => {
      const chainMonitor = createChainMonitor({}, keyedChain);
      sandbox.stub(chainMonitor.sourcifyChain, "getBlockNumber").resolves(1);
      sandbox.stub(chainMonitor as any, "pollBlocks");
      await chainMonitor.start();
      chainMonitor.stop();

      const created = chainLog.info
        .getCalls()
        .find((call) => call.args[0] === "Created ChainMonitor");
      expect(created, "No 'Created ChainMonitor' log").to.exist;
      expect(created!.args[1].rpcs).to.deep.equal([
        "https://rpc.example.com/***",
      ]);

      for (const level of Object.values(chainLog)) {
        for (const call of level.getCalls()) {
          expect(JSON.stringify(call.args)).to.not.include(API_KEY);
        }
      }
    });
  });
});
