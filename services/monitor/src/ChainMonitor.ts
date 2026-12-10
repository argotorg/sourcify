import { FileHash } from "./util";
import type { Block, TransactionResponse } from "ethers";
import { getCreateAddress } from "ethers";
import assert from "assert";
import { EventEmitter } from "stream";
import {
  AuxdataStyle,
  decode as bytecodeDecode,
} from "@ethereum-sourcify/bytecode-utils";
import type { SourcifyChain } from "@ethereum-sourcify/lib-sourcify";
import logger from "./logger";
import type { KnownDecentralizedStorageFetchers, MonitorConfig } from "./types";
import PendingContract from "./PendingContract";
import type { Logger } from "winston";
import type SimilarityVerificationClient from "./SimilarityVerificationClient";

function createsContract(tx: TransactionResponse): boolean {
  return !tx.to;
}

const NEW_BLOCK_EVENT = "new-block";

// How many recently found addresses each chain keeps to skip duplicates
const RECENT_CONTRACTS_LIMIT = 10_000;

/**
 * A monitor that periodically checks for new contracts on a single chain.
 */
export default class ChainMonitor extends EventEmitter {
  public sourcifyChain: SourcifyChain;
  private sourceFetchers: KnownDecentralizedStorageFetchers;
  private sourcifyServerURLs: string[];
  private similarityVerificationClient: SimilarityVerificationClient;

  private chainLogger: Logger;
  private startBlock?: number;
  private blockInterval: number;
  private blockIntervalFactor: number;
  private blockIntervalUpperLimit: number;
  private blockIntervalLowerLimit: number;
  private bytecodeInterval: number;
  private bytecodeNumberOfTries: number;
  private running = false;
  private blockPauseLogInterval: NodeJS.Timeout | null = null;
  private traceInterval: number;
  private traceNumberOfTries: number;
  private traceDelay: number;
  private startRetryInterval: number;
  private startRetryMaxInterval: number;
  private startRetryTimeout: NodeJS.Timeout | null = null;
  // Failed starts since the last successful start. Sets the wait before the next try.
  private startFailures = 0;
  // start() and stop() each increase this number. A start() call whose number is no longer
  // the current one was overtaken by a stop() (or a stop() and a new start()) and must not continue.
  private startAttempt = 0;
  private monitorFactories: boolean;
  // Insertion-ordered, so the first entry is the oldest
  private recentContracts = new Set<string>();

  constructor(
    sourcifyChain: SourcifyChain,
    sourceFetchers: KnownDecentralizedStorageFetchers,
    monitorConfig: MonitorConfig,
    similarityVerificationClient: SimilarityVerificationClient,
  ) {
    super();
    this.sourcifyChain = sourcifyChain;
    this.sourceFetchers = sourceFetchers; // TODO: handle multipe
    this.similarityVerificationClient = similarityVerificationClient;
    this.chainLogger = logger.child({
      moduleName: "ChainMonitor #" + this.sourcifyChain.chainId,
      chainId: this.sourcifyChain.chainId,
    });

    this.sourcifyServerURLs = monitorConfig.sourcifyServerURLs;
    this.monitorFactories = monitorConfig.monitorFactories || false;

    const chainConfig = {
      ...monitorConfig.defaultChainConfig,
      ...(monitorConfig.chainConfigs?.[this.sourcifyChain.chainId] || {}),
    };

    this.startBlock = chainConfig.startBlock;
    this.bytecodeInterval = chainConfig.bytecodeInterval;
    this.blockInterval = chainConfig.blockInterval;
    this.blockIntervalFactor = chainConfig.blockIntervalFactor;
    assert(this.blockIntervalFactor > 1);
    this.blockIntervalUpperLimit = chainConfig.blockIntervalUpperLimit;
    this.blockIntervalLowerLimit = chainConfig.blockIntervalLowerLimit;
    this.bytecodeNumberOfTries = chainConfig.bytecodeNumberOfTries;
    this.traceInterval = chainConfig.traceInterval;
    this.traceNumberOfTries = chainConfig.traceNumberOfTries;
    this.traceDelay = chainConfig.traceDelay;
    this.startRetryInterval = chainConfig.startRetryInterval;
    this.startRetryMaxInterval = chainConfig.startRetryMaxInterval;
    // Log only config values and masked RPC URLs. The RPC objects of sourcifyChain
    // hold the secret URLs and headers, so never log sourcifyChain or `this` as a whole.
    this.chainLogger.info("Created ChainMonitor", {
      ...chainConfig,
      monitorFactories: this.monitorFactories,
      traceSupport: this.sourcifyChain.traceSupport,
      rpcs: this.sourcifyChain.rpcs.map((rpc) => rpc.maskedUrl),
      sourcifyServerURLs: this.sourcifyServerURLs,
    });
  }

  start = async (): Promise<void> => {
    this.chainLogger.info("Starting ChainMonitor");
    if (this.running) {
      this.chainLogger.warn("ChainMonitor already running");
      return;
    }
    // A retry can be pending if an outside caller starts the monitor during the wait
    this.cancelStartRetry();
    this.running = true;
    const attempt = ++this.startAttempt;
    try {
      if (this.startBlock === undefined) {
        this.chainLogger.info(
          "No start block provided. Starting from last block",
        );
        const blockNumber = await this.sourcifyChain.getBlockNumber();
        // stop() was called while the block number was fetched
        if (attempt !== this.startAttempt) return;
        this.startBlock = blockNumber;
      }
    } catch (error: any) {
      // stop() was called while the block number was fetched
      if (attempt !== this.startAttempt) return;
      this.running = false;
      this.startFailures++;
      // Without a retry, the chain stays unmonitored until the process restarts.
      // The wait doubles after each failure, up to startRetryMaxInterval.
      const retryInMs = Math.min(
        this.startRetryInterval * 2 ** (this.startFailures - 1),
        this.startRetryMaxInterval,
      );
      this.chainLogger.error("Error starting ChainMonitor", {
        error,
        failedStarts: this.startFailures,
        retryInMs,
      });
      this.startRetryTimeout = setTimeout(() => {
        this.startRetryTimeout = null;
        void this.start();
      }, retryInMs);
      return;
    }

    this.startFailures = 0;
    this.chainLogger.info("Starting polling", { block: this.startBlock });

    // Start polling
    this.pollBlocks(this.startBlock, attempt);

    // Listen to new blocks
    this.on(NEW_BLOCK_EVENT, this.processBlockListener);

    // Start logging block pause periodically
    this.startBlockPauseLogging();
  };

  /**
   * Stops the monitor after executing all pending requests.
   */
  stop = (): void => {
    this.chainLogger.info("Stopping ChainMonitor");
    this.running = false;
    // Makes a start() that is still waiting for the block number stale
    this.startAttempt++;
    this.startFailures = 0;
    this.cancelStartRetry();
    this.off(NEW_BLOCK_EVENT, this.processBlockListener);

    // Stop logging block pause
    this.stopBlockPauseLogging();
  };

  private cancelStartRetry = (): void => {
    if (this.startRetryTimeout) {
      clearTimeout(this.startRetryTimeout);
      this.startRetryTimeout = null;
    }
  };

  // Tries to get the next block by polling in variable intervals.
  // If the block is fetched, emits a creation event, decreases the pause between blocks, and goes to next block
  // If the block isn't there yet, it increases the pause between blocks.
  // It should eventually converge to the expected block interval of the chain.
  private pollBlocks = async (startBlockNumber: number, attempt: number) => {
    let currentBlockNumber = startBlockNumber;
    // After a stop() (and maybe a new start()), the loop of the old start ends
    const isStale = () => !this.running || attempt !== this.startAttempt;
    const pollNextBlock = async () => {
      if (isStale()) {
        return;
      }
      try {
        this.chainLogger.debug("Polling block", {
          currentBlockNumber,
          interval: this.blockInterval,
        });
        const block = await this.sourcifyChain.getBlock(
          currentBlockNumber,
          true,
        );
        // stop() was called while the block was fetched. The new loop (if any) fetches it again.
        if (isStale()) {
          return;
        }

        if (block) {
          this.adaptBlockPause("decrease");
          currentBlockNumber++;
          // A restart continues from the next block, not from the first start block
          this.startBlock = currentBlockNumber;
          this.emit(NEW_BLOCK_EVENT, block);
        } else {
          this.adaptBlockPause("increase");
        }

        // Continue polling
        setTimeout(pollNextBlock, this.blockInterval);
      } catch (error: any) {
        if (isStale()) {
          return;
        }
        this.chainLogger.error("Error fetching block", {
          currentBlockNumber,
          error,
        });
        this.adaptBlockPause("increase");
        // Continue polling
        setTimeout(pollNextBlock, this.blockInterval);
      }
    };

    pollNextBlock();
  };

  // ListenerFunction
  private processBlockListener = async (block: Block) => {
    this.chainLogger.silly("Block", block);

    for (const tx of block.prefetchedTransactions) {
      this.chainLogger.silly("Checking tx", {
        txHash: tx.hash,
        blockNumber: block.number,
      });
      this.chainLogger.silly("Tx", tx);
      if (createsContract(tx)) {
        const address = getCreateAddress(tx);
        this.chainLogger.info("Found new contract in block", {
          blockNumber: block.number,
          address,
          txHash: tx.hash,
        });
        this.processNewContract(tx.hash, address);
      }
    }

    // A block without transactions has no factory deploys. Its traces are an empty
    // array, which lib-sourcify treats as "not ready yet", so every try would fail.
    if (
      this.monitorFactories &&
      this.sourcifyChain.traceSupport &&
      block.transactions.length > 0
    ) {
      // Check factory contracts with traces
      this.checkFactoryCreatedAddresses(block);
    }
  };

  private async getCreatedAddressesWithRetries(
    block: Block,
  ): Promise<Record<string, string[]>> {
    for (let i = this.traceNumberOfTries; i > 0; i--) {
      this.chainLogger.debug("Fetching created addresses", {
        retryNumber: this.traceNumberOfTries - i + 1,
        blockNumber: block.number,
        traceInterval: this.traceInterval,
        maxRetries: this.traceNumberOfTries,
      });

      try {
        const factoryCreatedAddresses =
          await this.sourcifyChain.getCreatedAddressesFromBlockTraces(
            block.number,
          );
        return factoryCreatedAddresses;
      } catch (error: any) {
        await new Promise((resolve) => setTimeout(resolve, this.traceInterval));
        continue;
      }
    }

    this.chainLogger.error("No retries left for fetching created addresses", {
      blockNumber: block.number,
    });
    return {};
  }

  private checkFactoryCreatedAddresses = async (block: Block) => {
    if (this.traceDelay > 0) {
      // On some chains, it seems to take longer until traces are available from the rpc
      await new Promise((resolve) => setTimeout(resolve, this.traceDelay));
    }
    const factoryCreatedAddresses =
      await this.getCreatedAddressesWithRetries(block);
    for (const [txHash, addresses] of Object.entries(factoryCreatedAddresses)) {
      for (const address of addresses) {
        this.chainLogger.info(
          "Found new contract created by factory in block",
          {
            blockNumber: block.number,
            address,
            txHash,
          },
        );
        this.processNewContract(txHash, address);
      }
    }
  };

  private adaptBlockPause = (operation: "increase" | "decrease") => {
    const factor =
      operation === "increase"
        ? this.blockIntervalFactor
        : 1 / this.blockIntervalFactor;
    this.blockInterval *= factor;
    this.blockInterval = Math.min(
      this.blockInterval,
      this.blockIntervalUpperLimit,
    );
    this.blockInterval = Math.max(
      this.blockInterval,
      this.blockIntervalLowerLimit,
    );
    this.chainLogger.debug(`${operation.toUpperCase()} block pause.`, {
      blockInterval: this.blockInterval,
    });
  };

  private async fetchBytecode(address: string): Promise<string | null> {
    try {
      const bytecode = await this.sourcifyChain.getBytecode(address);
      if (bytecode === "0x") {
        this.chainLogger.debug("Bytecode is 0x", { address });
        return null;
      }
      this.chainLogger.debug("Fetched bytecode", { address });
      return bytecode;
    } catch (error: any) {
      this.chainLogger.error("Error fetching bytecode", { address, error });
      return null;
    }
  }

  private async getBytecodeWithRetries(address: string) {
    for (let i = this.bytecodeNumberOfTries; i > 0; i--) {
      this.chainLogger.debug("Fetching bytecode", {
        retryNumber: this.bytecodeNumberOfTries - i + 1,
        address,
        bytecodeInterval: this.bytecodeInterval,
        maxRetries: this.bytecodeNumberOfTries,
      });

      const bytecode = await this.fetchBytecode(address);

      if (bytecode !== null) {
        return bytecode;
      }

      await new Promise((resolve) =>
        setTimeout(resolve, this.bytecodeInterval),
      );
    }

    this.chainLogger.debug("No retries left for fetching bytecode", {
      address,
    });
    return null;
  }

  // Returns true if the address was already found recently, otherwise records it.
  // Without this, a contract found by both the tx check and the trace check is sent twice.
  private isRecentContract(address: string): boolean {
    const key = address.toLowerCase();
    if (this.recentContracts.has(key)) return true;
    this.recentContracts.add(key);
    if (this.recentContracts.size > RECENT_CONTRACTS_LIMIT) {
      const oldest = this.recentContracts.values().next().value;
      if (oldest !== undefined) this.recentContracts.delete(oldest);
    }
    return false;
  }

  // Function triggered when a new contract is found in a block.
  // Gets the contract bytecode, decodes the metadata hash, assembles the contract's files from DecentralizedStorage, and sends them to Sourcify servers.
  private processNewContract = async (
    creatorTxHash: string,
    address: string,
  ) => {
    if (this.isRecentContract(address)) {
      this.chainLogger.debug("Skipping contract that was already found", {
        address,
        creatorTxHash,
      });
      return;
    }
    try {
      let metadataHash: FileHash;
      const bytecode = await this.getBytecodeWithRetries(address);
      if (!bytecode) {
        this.chainLogger.warn("Could not fetch bytecode for contract", {
          address,
        });
        // Forget the address so that a later find can try again
        this.recentContracts.delete(address.toLowerCase());
        return;
      }
      try {
        /**
         * We decode the bytecode using `AuxdataStyle.SOLIDITY` since Solidity is currently
         * the only smart contract language that includes metadata information in its bytecode.
         * This metadata contains an IPFS CID that points to a JSON file with the contract's
         * source code and compiler settings.
         */
        const cborData = bytecodeDecode(bytecode, AuxdataStyle.SOLIDITY);
        metadataHash = FileHash.fromCborData(cborData);
      } catch (err: any) {
        this.chainLogger.info("Error extracting cborAuxdata or metadata hash", {
          address,
          err,
        });
        return;
      }

      if (this.sourceFetchers[metadataHash.origin] === undefined) {
        this.chainLogger.info("No source fetcher found", {
          address,
          origin: metadataHash.origin,
        });
        this.similarityVerificationClient.trigger(
          this.sourcifyChain.chainId,
          address,
          creatorTxHash,
        );
        return;
      }

      const pendingContract = new PendingContract(
        metadataHash,
        address,
        this.sourcifyChain.chainId,
        this.sourceFetchers,
      );
      this.chainLogger.debug("New pending contract", { address, metadataHash });
      try {
        await pendingContract.assemble();
      } catch (err: any) {
        this.chainLogger.info("Couldn't assemble contract", { address, err });
        this.similarityVerificationClient.trigger(
          this.sourcifyChain.chainId,
          address,
          creatorTxHash,
        );
        return;
      }
      if (!this.isEmpty(pendingContract.pendingSources)) {
        logger.warn("PendingSources not empty", {
          address: pendingContract.address,
          pendingSources: pendingContract.pendingSources,
        });
        this.similarityVerificationClient.trigger(
          this.sourcifyChain.chainId,
          address,
          creatorTxHash,
        );
        return;
      }

      this.chainLogger.info("Contract assembled", { address, metadataHash });
      this.chainLogger.silly("Contract assembled", {
        pendingContract,
      });

      this.sourcifyServerURLs.forEach(async (url) => {
        try {
          await pendingContract.sendToSourcifyServer(url, creatorTxHash);
        } catch (error: any) {
          this.chainLogger.error("Error sending contract to Sourcify server", {
            url,
            error,
            address,
          });
        }
      });
    } catch (error: any) {
      this.chainLogger.error("Error processing bytecode", { address, error });
    }
  };

  private startBlockPauseLogging = (): void => {
    this.blockPauseLogInterval = setInterval(() => {
      this.chainLogger.info("Current block pause", {
        chainId: this.sourcifyChain.chainId,
        blockInterval: this.blockInterval,
      });
    }, 60000); // Log every 60 seconds (1 minute)
  };

  private stopBlockPauseLogging = (): void => {
    if (this.blockPauseLogInterval) {
      clearInterval(this.blockPauseLogInterval);
      this.blockPauseLogInterval = null;
    }
  };

  private isEmpty(obj: object): boolean {
    return !Object.keys(obj).length && obj.constructor === Object;
  }
}
