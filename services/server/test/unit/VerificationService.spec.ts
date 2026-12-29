import { VerificationService } from "../../src/server/services/VerificationService";
import nock from "nock";
import fs from "fs";
import path from "path";
import os from "os";
import { expect } from "chai";
import { findSolcPlatform } from "@ethereum-sourcify/compilers";
import config from "config";
import { rimrafSync } from "rimraf";
import { getWorkerPoolThreadCounts } from "../../src/server/services/VerificationService";
import { StorageService } from "../../src/server/services/StorageService";
import { RWStorageIdentifiers } from "../../src/server/services/storageServices/identifiers";
import sinon from "sinon";
import type {
  EtherscanResult,
  SourcifyChainMap,
} from "@ethereum-sourcify/lib-sourcify";
import { SourcifyChain } from "@ethereum-sourcify/lib-sourcify";
import { SimilarityRecentlyFailedError } from "../../src/server/apiv2/errors";
import { testS3Bucket, testS3Path } from "../helpers/S3ClientMock";
import { MockVerificationExport } from "../helpers/mocks";

describe("VerificationService", function () {
  const sandbox = sinon.createSandbox();
  let verificationService: VerificationService;

  beforeEach(function () {
    // Clear any previously nocked interceptors
    nock.cleanAll();
    rimrafSync(path.join(testS3Path, testS3Bucket));
  });

  afterEach(async function () {
    // Ensure that all nock interceptors have been used
    nock.isDone();
    sandbox.restore();
    // Destroy the Piscina worker pool to free memory
    if (verificationService) {
      await verificationService.close();
    }
  });

  after(() => {
    rimrafSync(path.join(testS3Path, testS3Bucket));
  });

  function createMockStorageService(testVerificationId: string) {
    const mockStorageService = {
      performServiceOperation: sandbox.stub(),
    } as any;

    mockStorageService.performServiceOperation
      .withArgs("storeVerificationJob")
      .resolves(testVerificationId);

    mockStorageService.performServiceOperation
      .withArgs("setJobError")
      .resolves();

    return mockStorageService;
  }

  describe("similarity failure cooldown configuration", () => {
    function createService(cooldownSeconds: number) {
      const storage = createMockStorageService("similarity-job");
      const getBytecode = sandbox.stub().resolves("0x" + "60".repeat(100));
      storage.performServiceOperation
        .withArgs("getRecentFailedSimilarityVerification")
        .resolves(null);
      storage.performServiceOperation
        .withArgs("getSimilarityCandidateIdsByRuntimeCode")
        .resolves([]);
      verificationService = new VerificationService(
        {
          sourcifyChainMap: {
            "1": {
              getBytecode,
              getSourcifyChainObj: () => ({
                chainId: 1,
                name: "Test",
                rpcs: [],
                supported: true,
              }),
            },
          } as unknown as SourcifyChainMap,
          solcRepoPath: config.get("solcRepo"),
          solJsonRepoPath: config.get("solJsonRepo"),
          vyperRepoPath: config.get("vyperRepo"),
          feRepoPath: config.get("feRepo"),
          solarRepoPath: config.get("solarRepo"),
          similarityFailureCooldownSeconds: cooldownSeconds,
        },
        storage,
      );
      return { storage, getBytecode };
    }

    it("should honour a configured cooldown before fetching bytecode", async () => {
      const now = Date.now();
      sandbox.useFakeTimers({ now, toFake: ["Date"] });
      const { storage, getBytecode } = createService(15);
      storage.performServiceOperation
        .withArgs("getRecentFailedSimilarityVerification")
        .resolves(new Date(now - 10000));
      let error: unknown;
      try {
        await verificationService.verifyFromSimilarityViaWorker(
          "/v2/verify/similarity/1/address",
          "1",
          "address",
        );
      } catch (caught) {
        error = caught;
      }
      expect(error).to.be.instanceOf(SimilarityRecentlyFailedError);
      expect(
        (error as SimilarityRecentlyFailedError).retryAfterSeconds,
      ).to.equal(5);
      expect(getBytecode.called).to.be.false;
      expect(storage.performServiceOperation.calledWith("storeVerificationJob"))
        .to.be.false;
    });

    it("should disable the cooldown without querying failure history when configured to zero", async () => {
      const { storage, getBytecode } = createService(0);
      const id = await verificationService.verifyFromSimilarityViaWorker(
        "/v2/verify/similarity/1/address",
        "1",
        "address",
      );
      expect(id).to.equal("similarity-job");
      expect(getBytecode.calledOnce).to.be.true;
      expect(
        storage.performServiceOperation.calledWith(
          "getRecentFailedSimilarityVerification",
        ),
      ).to.be.false;
      await Promise.all(verificationService["runningTasks"]);
    });

    it("should report at least 1 second if the cooldown expires during the history lookup", async () => {
      const now = Date.now();
      const clock = sandbox.useFakeTimers({ now, toFake: ["Date"] });
      const { storage } = createService(1);
      storage.performServiceOperation
        .withArgs("getRecentFailedSimilarityVerification")
        .callsFake(async () => {
          clock.tick(1);
          return new Date(now - 999);
        });
      let error: unknown;
      try {
        await verificationService.verifyFromSimilarityViaWorker(
          "/v2/verify/similarity/1/address",
          "1",
          "address",
        );
      } catch (caught) {
        error = caught;
      }
      expect(error).to.be.instanceOf(SimilarityRecentlyFailedError);
      expect(
        (error as SimilarityRecentlyFailedError).retryAfterSeconds,
      ).to.equal(1);
    });
  });

  function mockWorkerPoolError(verificationService: VerificationService) {
    const workerPoolStub = sandbox.stub(
      verificationService["workerPool"],
      "run",
    );
    workerPoolStub.rejects(new Error("Worker pool error"));
    return workerPoolStub;
  }

  it("should initialize compilers", async function () {
    rimrafSync(config.get("solcRepo"));
    rimrafSync(config.get("solJsonRepo"));

    const platform = findSolcPlatform() || "bin";
    const HOST_SOLC_REPO = "https://binaries.soliditylang.org";

    // Mock the list of solc versions to not download every single
    let releases: Record<string, string>;
    if (platform === "bin") {
      releases = {
        "0.8.26": "soljson-v0.8.26+commit.8a97fa7a.js",
        "0.6.12": "soljson-v0.6.12+commit.27d51765.js",
      };
      nock(HOST_SOLC_REPO, { allowUnmocked: true })
        .get("/bin/list.json")
        .reply(200, {
          releases,
        });
    } else if (platform === "macosx-amd64") {
      releases = {
        "0.8.26": "solc-macosx-amd64-v0.8.26+commit.8a97fa7a",
        "0.6.12": "solc-macosx-amd64-v0.6.12+commit.27d51765",
        "0.4.10": "solc-macosx-amd64-v0.4.10+commit.f0d539ae",
      };
      nock(HOST_SOLC_REPO, { allowUnmocked: true })
        .get("/macosx-amd64/list.json")
        .reply(200, {
          releases,
        });
    } else {
      releases = {
        "0.8.26": "solc-linux-amd64-v0.8.26+commit.8a97fa7a",
        "0.6.12": "solc-linux-amd64-v0.6.12+commit.27d51765",
        "0.4.10": "solc-linux-amd64-v0.4.10+commit.9e8cc01b",
      };
      nock(HOST_SOLC_REPO, { allowUnmocked: true })
        .get("/linux-amd64/list.json")
        .reply(200, {
          releases,
        });
    }

    verificationService = new VerificationService(
      {
        initCompilers: true,
        sourcifyChainMap: {},
        solcRepoPath: config.get("solcRepo"),
        solJsonRepoPath: config.get("solJsonRepo"),
        vyperRepoPath: config.get("vyperRepo"),
        feRepoPath: config.get("feRepo"),
        solarRepoPath: config.get("solarRepo"),
      },
      new StorageService({
        enabledServices: {
          read: RWStorageIdentifiers.RepositoryV1,
          writeOrWarn: [],
          writeOrErr: [],
        },
        serverUrl: "http://localhost",
        repositoryV1ServiceOptions: {
          repositoryPath: config.get("repositoryV1.path"),
        },
      }),
    );

    // Call the init method to trigger the download
    await verificationService.init();

    // Check if the files exist in the expected directory
    const downloadDir =
      platform === "bin"
        ? config.get<string>("solJsonRepo")
        : config.get<string>("solcRepo");

    Object.values(releases).forEach((release) => {
      expect(fs.existsSync(path.join(downloadDir, release))).to.be.true;
    });
  });

  it("should compute integer thread counts for the worker pool", function () {
    for (const availableParallelism of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const { minThreads, maxThreads } =
        getWorkerPoolThreadCounts(availableParallelism);
      expect(Number.isInteger(minThreads)).to.be.true;
      expect(Number.isInteger(maxThreads)).to.be.true;
      expect(minThreads).to.be.at.least(1);
      expect(maxThreads).to.be.at.least(minThreads);
    }
    expect(getWorkerPoolThreadCounts(1)).to.deep.equal({
      minThreads: 1,
      maxThreads: 2,
    });
    expect(getWorkerPoolThreadCounts(5)).to.deep.equal({
      minThreads: 2,
      maxThreads: 8,
    });
  });

  it("should send the global RPC timeout to the workers", function () {
    const defaultRpcTimeout = SourcifyChain.getGlobalRpcTimeout();
    SourcifyChain.setGlobalRpcTimeout(30000);
    try {
      verificationService = new VerificationService(
        {
          initCompilers: false,
          sourcifyChainMap: {},
          solcRepoPath: config.get("solcRepo"),
          solJsonRepoPath: config.get("solJsonRepo"),
          vyperRepoPath: config.get("vyperRepo"),
          feRepoPath: config.get("feRepo"),
          solarRepoPath: config.get("solarRepo"),
        },
        createMockStorageService("no-job"),
      );
    } finally {
      SourcifyChain.setGlobalRpcTimeout(defaultRpcTimeout);
    }

    expect(
      verificationService["workerPool"].options.workerData.rpcTimeout,
    ).to.equal(30000);
  });

  it("should not stop and start idle workers with an odd number of CPUs", async function () {
    sandbox.stub(os, "availableParallelism").returns(5);
    // The constructor uses 4 CPUs in CI
    sandbox.stub(process, "env").value({ ...process.env, CI: "false" });
    verificationService = new VerificationService(
      {
        initCompilers: false,
        sourcifyChainMap: {},
        solcRepoPath: config.get("solcRepo"),
        solJsonRepoPath: config.get("solJsonRepo"),
        vyperRepoPath: config.get("vyperRepo"),
        feRepoPath: config.get("feRepo"),
        solarRepoPath: config.get("solarRepo"),
        workerIdleTimeout: 20,
      },
      createMockStorageService("no-job"),
    );
    const workerPool = verificationService["workerPool"];
    let workersCreated = 0;
    let workersDestroyed = 0;
    workerPool.on("workerCreate", () => workersCreated++);
    workerPool.on("workerDestroy", () => workersDestroyed++);

    await new Promise((resolve) => setTimeout(resolve, 1000));

    expect(workersDestroyed).to.equal(0);
    expect(workersCreated).to.equal(workerPool.options.minThreads);
  });

  it("should handle workerPool.run errors and set job error as internal_error", async function () {
    const verificationId = "test-verification-id";
    const mockStorageService = createMockStorageService(verificationId);

    verificationService = new VerificationService(
      {
        initCompilers: false,
        sourcifyChainMap: {},
        solcRepoPath: config.get("solcRepo"),
        solJsonRepoPath: config.get("solJsonRepo"),
        vyperRepoPath: config.get("vyperRepo"),
        feRepoPath: config.get("feRepo"),
        solarRepoPath: config.get("solarRepo"),
      },
      mockStorageService,
    );

    mockWorkerPoolError(verificationService);

    const mockEtherscanResult: EtherscanResult = {
      ContractName: "TestContract",
      SourceCode: "contract TestContract {}",
      ABI: "[]",
      CompilerVersion: "v0.8.26+commit.8a97fa7a",
      OptimizationUsed: "0",
      Runs: "200",
      ConstructorArguments: "",
      EVMVersion: "default",
      Library: "",
      LicenseType: "",
      Proxy: "0",
      Implementation: "",
      SwarmSource: "",
    };

    // Call the method that should handle worker errors
    verificationService.verifyFromEtherscanViaWorker(
      "test-endpoint",
      "1",
      "0x1234567890123456789012345678901234567890",
      mockEtherscanResult,
    );

    // Wait for the async task to complete
    await new Promise((resolve) => setTimeout(resolve, 1));

    // Verify the job error was set with internal_error
    const setJobErrorCall = mockStorageService.performServiceOperation
      .getCalls()
      .find((call: any) => call.args[0] === "setJobError");
    expect(setJobErrorCall).to.not.be.undefined;

    // The setJobError call has args: ["setJobError", [verificationId, Date, errorExport]]
    const setJobErrorArgs = setJobErrorCall.args[1];
    expect(setJobErrorArgs[0]).to.equal(verificationId);
    expect(setJobErrorArgs[1]).to.be.instanceOf(Date);
    expect(setJobErrorArgs[2]).to.deep.include({
      customCode: "internal_error",
    });
    expect(setJobErrorArgs[2].errorId).to.be.a("string");
  });

  it("should store verification input data to S3 after failed verification", async function () {
    const verificationId = "test-verification-id-s3";
    const mockStorageService = createMockStorageService(verificationId);

    verificationService = new VerificationService(
      {
        initCompilers: false,
        sourcifyChainMap: {},
        solcRepoPath: config.get("solcRepo"),
        solJsonRepoPath: config.get("solJsonRepo"),
        vyperRepoPath: config.get("vyperRepo"),
        feRepoPath: config.get("feRepo"),
        solarRepoPath: config.get("solarRepo"),
        debugDataS3Config: {
          bucket: testS3Bucket,
          region: "test-region",
          accessKeyId: "test-key",
          secretAccessKey: "test-secret",
        },
      },
      mockStorageService,
    );

    mockWorkerPoolError(verificationService);

    verificationService.verifyFromMetadataViaWorker(
      "test-endpoint",
      "1",
      "0x1234567890123456789012345678901234567890",
      MockVerificationExport.compilation.metadata!,
      MockVerificationExport.compilation.sources,
    );

    await new Promise((resolve) => setTimeout(resolve, 100));

    const s3FilePath = path.join(
      testS3Path,
      testS3Bucket,
      "failed-verification-inputs",
      `${verificationId}.json`,
    );

    expect(fs.existsSync(s3FilePath)).to.be.true;

    const storedData = JSON.parse(fs.readFileSync(s3FilePath, "utf-8"));
    expect(storedData).to.deep.include({
      chainId: "1",
      address: "0x1234567890123456789012345678901234567890",
    });
    expect(storedData.metadata).to.deep.equal(
      MockVerificationExport.compilation.metadata,
    );
    expect(storedData.sources).to.deep.equal(
      MockVerificationExport.compilation.sources,
    );
  });

  it("should not throw if S3 storage fails during failed verification", async function () {
    const verificationId = "test-verification-id-s3-fail";
    const mockStorageService = createMockStorageService(verificationId);

    verificationService = new VerificationService(
      {
        initCompilers: false,
        sourcifyChainMap: {},
        solcRepoPath: config.get("solcRepo"),
        solJsonRepoPath: config.get("solJsonRepo"),
        vyperRepoPath: config.get("vyperRepo"),
        feRepoPath: config.get("feRepo"),
        solarRepoPath: config.get("solarRepo"),
        debugDataS3Config: {
          bucket: testS3Bucket,
          region: "test-region",
          accessKeyId: "test-key",
          secretAccessKey: "test-secret",
        },
      },
      mockStorageService,
    );

    mockWorkerPoolError(verificationService);

    const s3ClientStub = sandbox.stub(
      verificationService["debugDataS3Client"]!,
      "send",
    );
    s3ClientStub.rejects(new Error("S3 storage error"));

    verificationService.verifyFromMetadataViaWorker(
      "test-endpoint",
      "1",
      "0x1234567890123456789012345678901234567890",
      MockVerificationExport.compilation.metadata!,
      MockVerificationExport.compilation.sources,
    );

    await new Promise((resolve) => setTimeout(resolve, 100));

    const setJobErrorCall = mockStorageService.performServiceOperation
      .getCalls()
      .find((call: any) => call.args[0] === "setJobError");
    expect(setJobErrorCall).to.not.be.undefined;
    expect(s3ClientStub.called).to.be.true;
  });
});
