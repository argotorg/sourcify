import type { EthersError, JsonRpcProvider } from 'ethers';
import {
  FetchRequest,
  Network,
  TransactionReceipt,
  TransactionResponse,
  getAddress,
  toQuantity,
} from 'ethers';
import { logDebug, logInfo, logWarn } from '../logger';
import { getHttpStatus, isAuthFailure, summarizeRpcError } from './rpcErrors';
import { SourcifyJsonRpcProvider } from './SourcifyJsonRpcProvider';
import type {
  CallFrame,
  FactoryCreationData,
  FetchContractCreationTxMethods,
  FetchRequestRPC,
  SourcifyChainInstance,
  SourcifyRpc,
} from './SourcifyChainTypes';

type SourcifyRpcWithProvider = SourcifyRpc & {
  provider?: JsonRpcProvider;
};

export function createFetchRequest(rpc: FetchRequestRPC): FetchRequest {
  const ethersFetchReq = new FetchRequest(rpc.url);
  ethersFetchReq.setHeader('Content-Type', 'application/json');
  const headers = rpc.headers;
  if (headers) {
    headers.forEach(({ headerName, headerValue }) => {
      ethersFetchReq.setHeader(headerName, headerValue);
    });
  }
  return ethersFetchReq;
}

export class RpcFailure extends Error {
  /** The code of the original error, e.g. 'SERVER_ERROR' */
  code?: string;
  /** The HTTP status of the original error, if the RPC answered with one */
  status?: number;

  constructor(message: string, original?: unknown) {
    super(message);
    if (typeof original === 'object' && original !== null) {
      const { code } = original as { code?: unknown };
      if (typeof code === 'string') {
        this.code = code;
      }
      this.status = getHttpStatus(original);
    }
  }
}

/** An HTTP 401 or 403 response. Marks the RPC as unhealthy, except for trace calls. */
export class RpcAuthFailure extends RpcFailure {}

/** A conclusive negative answer that no other RPC can change, e.g. the tx provably doesn't create the expected contract. Stops the RPC retry loop. */
export class DefinitiveError extends Error {}

export type SourcifyChainMap = {
  [chainId: string]: SourcifyChain;
};

export class SourcifyChain {
  name: string;
  readonly title?: string | undefined;
  readonly chainId: number;
  readonly rpcs: SourcifyRpcWithProvider[];
  /** Whether the chain supports tracing, used for fetching the creation bytecode for factory contracts */
  readonly traceSupport?: boolean;
  readonly supported: boolean;
  /**
   * When true, the chain is hidden from public listings such as the /chains
   * endpoint and the /v2/contract/all-chains/{address} response. Verification
   * for the chain still works when its chainId is explicitly requested.
   */
  readonly hidden: boolean;
  readonly fetchContractCreationTxUsing?: FetchContractCreationTxMethods;
  readonly etherscanApi?: {
    supported: boolean;
    apiKeyEnvName?: string;
    url?: string;
  };

  private static rpcTimeout: number = 10 * 1000;

  /**
   * Sets the global RPC timeout for all SourcifyChain instances
   * @param timeoutMs Timeout in milliseconds
   */
  public static setGlobalRpcTimeout(timeoutMs: number): void {
    SourcifyChain.rpcTimeout = timeoutMs;
  }

  public static getGlobalRpcTimeout(): number {
    return SourcifyChain.rpcTimeout;
  }

  constructor(sourcifyChainObj: SourcifyChainInstance) {
    this.name = sourcifyChainObj.name;
    this.title = sourcifyChainObj.title;
    this.chainId = sourcifyChainObj.chainId;
    this.supported = sourcifyChainObj.supported;
    this.hidden = sourcifyChainObj.hidden ?? false;
    this.fetchContractCreationTxUsing =
      sourcifyChainObj.fetchContractCreationTxUsing;
    this.etherscanApi = sourcifyChainObj.etherscanApi;

    this.rpcs = sourcifyChainObj.rpcs;
    this.traceSupport = this.rpcs.some((r) => r.traceSupport !== undefined);

    if (!this.supported) return; // Don't create providers if chain is not supported

    if (!this.rpcs.length)
      throw new Error(
        'No RPC provider was given for this chain with id ' +
          this.chainId +
          ' and name ' +
          this.name,
      );

    // Create providers and store them in rpcs
    for (const sourcifyRpc of this.rpcs) {
      const rpc = sourcifyRpc.rpc;
      let provider: JsonRpcProvider | undefined;
      const ethersNetwork = new Network(this.name, this.chainId);
      if (typeof rpc === 'string') {
        if (rpc.startsWith('http')) {
          // Use staticNetwork to avoid sending unnecessary eth_chainId requests
          provider = new SourcifyJsonRpcProvider(rpc, ethersNetwork, {
            staticNetwork: ethersNetwork,
          });
        } else {
          // Do not use WebSockets because of not being able to catch errors on websocket initialization. Most networks don't support WebSockets anyway. See https://github.com/ethers-io/ethers.js/discussions/2896
        }
      } else {
        // else: rpc is of type FetchRequestRPC
        // Build ethers.js FetchRequest object for custom rpcs with auth headers
        const ethersFetchReq = createFetchRequest(rpc);
        provider = new SourcifyJsonRpcProvider(ethersFetchReq, ethersNetwork, {
          staticNetwork: ethersNetwork,
        });
      }
      sourcifyRpc.provider = provider;
    }
  }

  getSourcifyChainObj = (): SourcifyChainInstance => {
    return {
      name: this.name,
      title: this.title,
      chainId: this.chainId,
      // eslint-disable-next-line
      rpcs: this.rpcs.map(({ provider: _provider, ...rest }) => rest), // SourcifyChainInstance should not include class instances
      supported: this.supported,
      hidden: this.hidden,
      fetchContractCreationTxUsing: this.fetchContractCreationTxUsing,
      etherscanApi: this.etherscanApi,
    };
  };

  private isRpcBlocked(rpc: SourcifyRpcWithProvider): boolean {
    if (!rpc.health || rpc.health.consecutiveFailures === 0) {
      return false;
    }
    const now = Date.now();
    return (
      rpc.health.nextRetryTime !== undefined && now < rpc.health.nextRetryTime
    );
  }

  private recordRpcSuccess(rpc: SourcifyRpcWithProvider): void {
    if (rpc.health && rpc.health.consecutiveFailures > 0) {
      logInfo('RPC recovered', {
        maskedUrl: rpc.maskedUrl,
        chainId: this.chainId,
        previousFailures: rpc.health.consecutiveFailures,
        failedForMs:
          rpc.health.failingSince !== undefined
            ? Date.now() - rpc.health.failingSince
            : undefined,
      });
    }
    rpc.health = {
      consecutiveFailures: 0,
      nextRetryTime: undefined,
    };
  }

  private recordRpcFailure(rpc: SourcifyRpcWithProvider): void {
    const BACKOFF_SCHEDULE = [
      // allow one retry immediately
      0,
      10_000, // 10 seconds
      60_000, // 1 minute
      600_000, // 10 minutes
      3_600_000, // 1 hour
      86_400_000, // 24 hours
    ];

    const now = Date.now();
    if (!rpc.health) {
      rpc.health = { consecutiveFailures: 0 };
    }
    if (rpc.health.consecutiveFailures === 0) {
      rpc.health.failingSince = now;
    }
    rpc.health.consecutiveFailures++;

    const backoffIndex = Math.min(
      rpc.health.consecutiveFailures - 1,
      BACKOFF_SCHEDULE.length - 1,
    );
    const backoffMs = BACKOFF_SCHEDULE[backoffIndex];
    rpc.health.nextRetryTime = now + backoffMs;
  }

  private async executeWithCircuitBreaker<T>(
    operation: (rpc: SourcifyRpcWithProvider) => Promise<{
      result?: T;
      tryNext?: boolean;
    }>,
    operationName: string,
  ): Promise<T> {
    // Counts the RPCs that cannot serve this call because they are blocked or failed.
    // If this equals the number of RPCs, the chain has no healthy RPC left.
    let unhealthyRpcs = 0;
    for (const rpc of this.rpcs) {
      if (!rpc.provider || this.isRpcBlocked(rpc)) {
        unhealthyRpcs++;
        continue;
      }

      try {
        const { result, tryNext } = await operation(rpc);

        if (tryNext) {
          // In some cases, the RPC is successful but does not return the desired data
          logDebug('RPC successful but did not return data, trying next RPC', {
            operation: operationName,
            maskedUrl: rpc.maskedUrl,
            chainId: this.chainId,
          });
          // Don't record success here, as RPC might have been skipped in this case
          continue;
        } else if (result !== undefined) {
          this.recordRpcSuccess(rpc);
          return result;
        }
      } catch (error) {
        if (error instanceof DefinitiveError) {
          throw error;
        }
        if (error instanceof RpcFailure) {
          this.recordRpcFailure(rpc);
          unhealthyRpcs++;
          logWarn('RPC operation failed, marking as unhealthy', {
            operation: operationName,
            maskedUrl: rpc.maskedUrl,
            chainId: this.chainId,
            error: summarizeRpcError(error),
            consecutiveFailures: rpc.health?.consecutiveFailures,
            failingForMs:
              rpc.health?.failingSince !== undefined
                ? Date.now() - rpc.health.failingSince
                : undefined,
          });
          continue;
        }

        logInfo('RPC operation threw error', {
          operation: operationName,
          error: summarizeRpcError(error),
          maskedUrl: rpc.maskedUrl,
          chainId: this.chainId,
        });
        // Don't mark as unhealthy, since this does not indicate an RPC failure.
        continue;
      }
    }

    // Warn only if no RPC is healthy. If an RPC answered without the data,
    // or threw an error that is not an RPC failure, the cause is the request, not the RPCs.
    const log = unhealthyRpcs === this.rpcs.length ? logWarn : logInfo;
    log('All RPCs failed or are blocked', {
      operation: operationName,
      chainId: this.chainId,
      unhealthyRpcs,
      totalRpcs: this.rpcs.length,
    });
    throw new Error(
      `All RPCs failed or are blocked for ${operationName} on chain ${this.chainId}`,
    );
  }

  rejectInMs = (host?: string) =>
    new Promise<never>((_resolve, reject) => {
      setTimeout(
        () => reject(new RpcFailure(`RPC ${host} took too long to respond`)),
        SourcifyChain.rpcTimeout,
      );
    });

  callProviderWithTimeout = async <T>(
    providerPromise: Promise<T>,
    maskedRpcUrl?: string,
  ): Promise<T> => {
    try {
      return await Promise.race([
        providerPromise,
        this.rejectInMs(maskedRpcUrl),
      ]);
    } catch (err) {
      // The code 'SERVER_ERROR' shouldn't be used here because it can be returned if a block is not published yet
      // The exception is an HTTP 401 or 403 response. These statuses do not depend on the request content,
      // so they cannot be the answer for a block that is not published yet.
      if (
        (err as EthersError)?.code === 'TIMEOUT' ||
        (err as EthersError)?.code === 'NETWORK_ERROR'
      ) {
        throw new RpcFailure(
          (err as EthersError)?.message ||
            'RPC failure: Ethers timeout or network error',
          err,
        );
      }
      if (isAuthFailure(err)) {
        throw new RpcAuthFailure(
          (err as EthersError)?.shortMessage ||
            'RPC failure: server rejected the request with 401 or 403',
          err,
        );
      }
      throw err;
    }
  };

  getTx = async (creatorTxHash: string) => {
    return this.executeWithCircuitBreaker(async (rpc) => {
      if (!rpc.provider) {
        return { tryNext: true };
      }

      logDebug('Fetching tx', {
        creatorTxHash,
        maskedProviderUrl: rpc.maskedUrl,
      });
      const tx = await this.callProviderWithTimeout(
        rpc.provider.getTransaction(creatorTxHash),
        rpc.maskedUrl,
      );

      if (tx instanceof TransactionResponse) {
        logInfo('Fetched tx', {
          creatorTxHash,
          maskedProviderUrl: rpc.maskedUrl,
        });
        return { result: tx };
      } else {
        // RPC did not fail but tx not found
        logWarn('Transaction not found on this RPC', {
          creatorTxHash,
          maskedProviderUrl: rpc.maskedUrl,
          chainId: this.chainId,
        });
        return { tryNext: true };
      }
    }, `getTx(${creatorTxHash})`);
  };

  getTxReceipt = async (creatorTxHash: string) => {
    return this.executeWithCircuitBreaker(async (rpc) => {
      if (!rpc.provider) {
        return { tryNext: true };
      }

      const receipt = await this.callProviderWithTimeout(
        rpc.provider.getTransactionReceipt(creatorTxHash),
        rpc.maskedUrl,
      );

      if (receipt instanceof TransactionReceipt) {
        logInfo('Fetched tx receipt', {
          creatorTxHash,
          maskedProviderUrl: rpc.maskedUrl,
          chainId: this.chainId,
        });
        return { result: receipt };
      } else {
        // RPC did not fail but tx receipt not found
        logWarn('Transaction receipt not found on this RPC', {
          creatorTxHash,
          maskedProviderUrl: rpc.maskedUrl,
          chainId: this.chainId,
        });
        return { tryNext: true };
      }
    }, `getTxReceipt(${creatorTxHash})`);
  };

  /**
   * Tries to fetch the creation bytecode for a factory contract with the available methods.
   * Not limited to traces but might fetch it from other resources too.
   */
  getCreationBytecodeForFactory = async (
    creatorTxHash: string,
    address: string,
  ): Promise<string> => {
    const { creationBytecode } = await this.getCreationDataForFactory(
      creatorTxHash,
      address,
    );
    return creationBytecode;
  };

  /**
   * Fetches the creation bytecode of a factory contract and the runtime bytecode
   * that the creation deployed, from the traces of the creation transaction.
   */
  getCreationDataForFactory = async (
    creatorTxHash: string,
    address: string,
  ): Promise<FactoryCreationData> => {
    // TODO: Alternative methods e.g. getting from Coleslaw. Not only traces.
    return this.getRpcDataViaTraceType(
      (rpc, creatorTxHash, address) =>
        this.extractCreationDataFromParityTraceProvider(
          rpc,
          creatorTxHash,
          address,
        ),
      (rpc, creatorTxHash, address) =>
        this.extractCreationDataFromGethTraceProvider(
          rpc,
          creatorTxHash,
          address,
        ),
      `getCreationDataForFactory(${creatorTxHash}, ${address})`,
      creatorTxHash,
      address,
    );
  };

  /**
   * Tries to fetch the addresses that contracts created (factory deploys) in a block with the available methods.
   * Top-level deploys (a tx with no `to`) are not returned: callers find them in the block's transactions.
   */
  getCreatedAddressesFromBlockTraces = async (
    blockNumber: number,
  ): Promise<Record<string, string[]>> => {
    return this.getRpcDataViaTraceType(
      (rpc, blockNumber) =>
        this.extractCreatedAddressesFromParityTraceProvider(rpc, blockNumber),
      (rpc, blockNumber) =>
        this.extractCreatedAddressesFromGethTraceProvider(rpc, blockNumber),
      `getCreatedAddressesFromBlockTraces(${blockNumber})`,
      blockNumber,
    );
  };

  private getRpcDataViaTraceType = async <P extends any[], R>(
    parityStyleMethod: (rpc: SourcifyRpcWithProvider, ...args: P) => Promise<R>,
    gethStyleMethod: (rpc: SourcifyRpcWithProvider, ...args: P) => Promise<R>,
    operationName: string,
    ...args: P
  ): Promise<R> => {
    if (!this.traceSupport) {
      throw new Error(
        `No trace support for chain ${this.chainId}. No other method to get the data`,
      );
    }

    return this.executeWithCircuitBreaker(async (rpc) => {
      if (!rpc.provider || !rpc.traceSupport) {
        return { tryNext: true };
      }

      const { traceSupport: type } = rpc;

      // Parity type `trace_transaction`
      if (type === 'trace_transaction') {
        logDebug('Fetching from parity traces', {
          maskedProviderUrl: rpc.maskedUrl,
          chainId: this.chainId,
          ...args,
        });
        try {
          const result = await parityStyleMethod(rpc, ...args);
          return { result };
        } catch (e: any) {
          // A 401 or 403 can apply to the trace method only, so it must not block the RPC.
          if (
            (e instanceof RpcFailure && !(e instanceof RpcAuthFailure)) ||
            e instanceof DefinitiveError
          ) {
            throw e;
          }
          logInfo('Failed to fetch from parity traces', {
            maskedProviderUrl: rpc.maskedUrl,
            chainId: this.chainId,
            error: summarizeRpcError(e),
            ...args,
          });
          return { tryNext: true };
        }
      }
      // Geth type `debug_traceTransaction`
      else if (type === 'debug_traceTransaction') {
        logDebug('Fetching from geth traces', {
          maskedProviderUrl: rpc.maskedUrl,
          chainId: this.chainId,
          ...args,
        });
        try {
          const result = await gethStyleMethod(rpc, ...args);
          return { result };
        } catch (e: any) {
          // A 401 or 403 can apply to the trace method only, so it must not block the RPC.
          if (
            (e instanceof RpcFailure && !(e instanceof RpcAuthFailure)) ||
            e instanceof DefinitiveError
          ) {
            throw e;
          }
          logInfo('Failed to fetch from geth traces', {
            maskedProviderUrl: rpc.maskedUrl,
            chainId: this.chainId,
            error: summarizeRpcError(e),
            ...args,
          });
          return { tryNext: true };
        }
      }

      return { tryNext: true };
    }, operationName);
  };

  /**
   * Returns a predicate telling whether a Parity style trace reverted, either itself
   * or through an ancestor frame (a `traceAddress` prefix), whose revert also discards it.
   */
  private buildParityRevertedCheck(traces: any[]) {
    const failedFrames = new Set(
      traces
        .filter((trace) => trace.error)
        .map(
          (trace) =>
            `${trace.transactionHash ?? ''}:${(trace.traceAddress ?? []).join('.')}`,
        ),
    );
    return (trace: any): boolean => {
      const traceAddress: number[] = trace.traceAddress ?? [];
      for (let i = 0; i <= traceAddress.length; i++) {
        const frameKey = `${trace.transactionHash ?? ''}:${traceAddress.slice(0, i).join('.')}`;
        if (failedFrames.has(frameKey)) return true;
      }
      return false;
    };
  }

  /**
   * For Parity style traces `trace_transaction`
   * Extracts the creation bytecode from the traces of a transaction
   */
  extractCreationBytecodeFromParityTraceProvider = async (
    rpc: SourcifyRpcWithProvider,
    creatorTxHash: string,
    address: string,
  ): Promise<string> => {
    const { creationBytecode } =
      await this.extractCreationDataFromParityTraceProvider(
        rpc,
        creatorTxHash,
        address,
      );
    return creationBytecode;
  };

  /**
   * For Parity style traces `trace_transaction`
   * Extracts the creation bytecode and the deployed runtime bytecode from the traces of a transaction
   */
  private extractCreationDataFromParityTraceProvider = async (
    rpc: SourcifyRpcWithProvider,
    creatorTxHash: string,
    address: string,
  ): Promise<FactoryCreationData> => {
    if (!rpc.provider) throw new Error('No provider found in rpc');
    const provider = rpc.provider;

    const traces = await this.callProviderWithTimeout(
      provider.send('trace_transaction', [creatorTxHash]),
      rpc.maskedUrl,
    );

    if (traces instanceof Array && traces.length > 0) {
      logDebug('Fetched tx traces for creation tx hash', {
        creatorTxHash,
        maskedProviderUrl: rpc.maskedUrl,
        chainId: this.chainId,
      });
    } else {
      throw new Error(
        `Transaction's traces of tx hash ${creatorTxHash} on RPC ${rpc.maskedUrl} and chain ${this.chainId} received empty or malformed response`,
      );
    }

    const isReverted = this.buildParityRevertedCheck(traces);
    // Reverted creates never deployed anything; old OpenEthereum nodes also omit `result` on them
    const createTraces = traces.filter(
      (trace: any) => trace.type === 'create' && !isReverted(trace),
    );
    // This line makes sure the tx in question is indeed for the contract being verified and not a random tx.
    const contractTrace = createTraces.find(
      (trace) =>
        (trace.result?.address as string | undefined)?.toLowerCase() ===
        address.toLowerCase(),
    );
    if (!contractTrace) {
      // The trace is immutable, so no other RPC can answer differently
      throw new DefinitiveError(
        `Provided tx ${creatorTxHash} does not create the expected contract ${address}. Created contracts by this tx: ${createTraces
          .map((t) => t.result?.address)
          .filter(Boolean)
          .join(', ')}`,
      );
    }
    logDebug('Found contract bytecode in traces', {
      address,
      creatorTxHash,
      chainId: this.chainId,
    });
    const creationBytecode = contractTrace.action?.init;
    if (!creationBytecode || typeof creationBytecode !== 'string') {
      throw new Error('.action.init not found in traces');
    }
    // A plain Error lets the next RPC try
    const deployedRuntimeBytecode = contractTrace.result?.code;
    if (
      !deployedRuntimeBytecode ||
      typeof deployedRuntimeBytecode !== 'string'
    ) {
      throw new Error('.result.code not found in traces');
    }
    return { creationBytecode, deployedRuntimeBytecode };
  };

  /**
   * For Parity style traces `trace_block`
   * Extracts the addresses that contracts created (factory deploys) from the traces of a block.
   * Top-level deploys (a tx with no `to`) are not returned: callers find them in the block's transactions.
   */
  extractCreatedAddressesFromParityTraceProvider = async (
    rpc: SourcifyRpcWithProvider,
    blockNumber: number,
  ): Promise<Record<string, string[]>> => {
    if (!rpc.provider) throw new Error('No provider found in rpc');
    const provider = rpc.provider;

    const traces = await this.callProviderWithTimeout(
      provider.send('trace_block', [toQuantity(blockNumber)]),
      rpc.maskedUrl,
    );

    if (traces instanceof Array && traces.length > 0) {
      logDebug('Fetched tx traces for block number', {
        blockNumber,
        maskedProviderUrl: rpc.maskedUrl,
        chainId: this.chainId,
      });
    } else {
      throw new Error(
        `Transaction's traces of block ${blockNumber} on RPC ${rpc.maskedUrl} and chain ${this.chainId} received empty or malformed response`,
      );
    }

    const isReverted = this.buildParityRevertedCheck(traces);
    const createdAddresses: Record<string, string[]> = {};
    for (const trace of traces) {
      if (trace.type !== 'create') continue;
      // An empty traceAddress is the root frame of the tx, i.e. a top-level deploy.
      // The Geth path skips it too, because it starts from the root frame's `calls`.
      if (
        Array.isArray(trace.traceAddress) &&
        trace.traceAddress.length === 0
      ) {
        continue;
      }
      if (isReverted(trace)) continue;
      if (!trace.result || !trace.result.address || !trace.transactionHash) {
        logWarn('Found create trace with missing data, skipping.', {
          blockNumber,
          maskedProviderUrl: rpc.maskedUrl,
          chainId: this.chainId,
        });
        continue;
      }
      if (!createdAddresses[trace.transactionHash]) {
        createdAddresses[trace.transactionHash] = [];
      }
      createdAddresses[trace.transactionHash].push(trace.result.address);
    }

    logDebug('Found created addresses from create traces', {
      blockNumber,
      maskedProviderUrl: rpc.maskedUrl,
      chainId: this.chainId,
      createdAddresses,
    });
    return createdAddresses;
  };

  /**
   * For Geth style traces `debug_traceTransaction`
   * Extracts the creation bytecode from the traces of a transaction
   */
  extractCreationBytecodeFromGethTraceProvider = async (
    rpc: SourcifyRpcWithProvider,
    creatorTxHash: string,
    address: string,
  ): Promise<string> => {
    const { creationBytecode } =
      await this.extractCreationDataFromGethTraceProvider(
        rpc,
        creatorTxHash,
        address,
      );
    return creationBytecode;
  };

  /**
   * For Geth style traces `debug_traceTransaction`
   * Extracts the creation bytecode and the deployed runtime bytecode from the traces of a transaction
   */
  private extractCreationDataFromGethTraceProvider = async (
    rpc: SourcifyRpcWithProvider,
    creatorTxHash: string,
    address: string,
  ): Promise<FactoryCreationData> => {
    if (!rpc.provider) throw new Error('No provider found in rpc');
    const provider = rpc.provider;

    const traces = await this.callProviderWithTimeout(
      provider.send('debug_traceTransaction', [
        creatorTxHash,
        { tracer: 'callTracer' },
      ]),
      rpc.maskedUrl,
    );

    if (traces?.type) {
      logDebug('Fetched tx traces for creation tx hash', {
        creatorTxHash,
        maskedProviderUrl: rpc.maskedUrl,
        chainId: this.chainId,
      });
    } else {
      throw new Error(
        `Transaction's traces of tx hash ${creatorTxHash} on RPC ${rpc.maskedUrl} and chain ${this.chainId} received empty or malformed response`,
      );
    }

    // The root frame is included: for a direct deployment it is itself the CREATE of the contract
    const createCalls: CallFrame[] = [];
    this.findCreateInDebugTraceTransactionCalls(
      [traces as CallFrame],
      createCalls,
    );

    if (createCalls.length === 0) {
      throw new Error(
        `No CREATE or CREATE2 calls found in the traces of ${creatorTxHash} on RPC ${rpc.maskedUrl} and chain ${this.chainId}`,
      );
    }

    // A call can have multiple contracts created. We need the one that matches the address we are verifying.
    const ourCreateCall = createCalls.find(
      (createCall) => createCall.to?.toLowerCase() === address.toLowerCase(),
    );

    if (!ourCreateCall) {
      // The trace is immutable, so no other RPC can answer differently
      throw new DefinitiveError(
        `No CREATE or CREATE2 call found for the address ${address} in the traces of ${creatorTxHash} on RPC ${rpc.maskedUrl} and chain ${this.chainId}`,
      );
    }

    const creationBytecode = ourCreateCall.input;
    if (!creationBytecode || typeof creationBytecode !== 'string') {
      throw new Error('.input not found in the CREATE frame of the traces');
    }
    // A plain Error lets the next RPC try
    const deployedRuntimeBytecode = ourCreateCall.output;
    if (
      !deployedRuntimeBytecode ||
      typeof deployedRuntimeBytecode !== 'string'
    ) {
      throw new Error('.output not found in the CREATE frame of the traces');
    }
    return { creationBytecode, deployedRuntimeBytecode };
  };

  /**
   * For Geth style traces `debug_traceBlockByNumber`
   * Extracts the addresses that contracts created (factory deploys) from the traces of a block.
   * Top-level deploys (a tx with no `to`) are not returned: callers find them in the block's transactions.
   */
  extractCreatedAddressesFromGethTraceProvider = async (
    rpc: SourcifyRpcWithProvider,
    blockNumber: number,
  ): Promise<Record<string, string[]>> => {
    if (!rpc.provider) throw new Error('No provider found in rpc');
    const provider = rpc.provider;

    const traces = await this.callProviderWithTimeout(
      provider.send('debug_traceBlockByNumber', [
        toQuantity(blockNumber),
        { tracer: 'callTracer' },
      ]),
      rpc.maskedUrl,
    );

    if (traces instanceof Array && traces.length > 0) {
      logDebug('Fetched tx traces for block number', {
        blockNumber,
        maskedProviderUrl: rpc.maskedUrl,
        chainId: this.chainId,
      });
    } else {
      throw new Error(
        `Transaction's traces of block ${blockNumber} on RPC ${rpc.maskedUrl} and chain ${this.chainId} received empty or malformed response`,
      );
    }

    const createdAddresses: Record<string, string[]> = {};
    // traces is an array of objects { txHash, result: CallFrame }
    for (const tracesForTx of traces) {
      if (!tracesForTx.txHash) {
        logWarn('Found trace item without tx hash, skipping.', {
          blockNumber,
          maskedProviderUrl: rpc.maskedUrl,
          chainId: this.chainId,
        });
        continue;
      }
      const txHash = tracesForTx.txHash;
      const createCalls: CallFrame[] = [];
      this.findCreateInDebugTraceTransactionCalls(
        (tracesForTx.result as CallFrame)?.calls || [],
        createCalls,
      );
      if (createCalls.length === 0) {
        continue;
      }
      if (!createdAddresses[txHash]) {
        createdAddresses[txHash] = [];
      }
      createdAddresses[txHash].push(...createCalls.map((call) => call.to));
    }

    logDebug('Found created addresses from create traces', {
      blockNumber,
      maskedProviderUrl: rpc.maskedUrl,
      chainId: this.chainId,
      createdAddresses,
    });
    return createdAddresses;
  };

  /**
   * Find CREATE or CREATE2 operations recursively in the call frames. Because a call can have nested calls.
   * Pushes the found call frames to the createCalls array.
   */
  private findCreateInDebugTraceTransactionCalls(
    calls: CallFrame[],
    createCalls: CallFrame[],
  ) {
    calls.forEach((call) => {
      // A reverted frame deployed nothing, including in its subcalls
      if (call?.error) return;
      if (call?.type === 'CREATE' || call?.type === 'CREATE2') {
        createCalls.push(call);
      }
      // A created contract's constructor can itself create contracts
      if (call?.calls?.length > 0) {
        this.findCreateInDebugTraceTransactionCalls(call.calls, createCalls);
      }
    });
  }

  /**
   * Fetches the contract's deployed bytecode from SourcifyChain's rpc's.
   * Tries to fetch sequentially if the first RPC is a local eth node. Fetches in parallel otherwise.
   *
   * @param {SourcifyChain} sourcifyChain - chain object with rpc's
   * @param {string} address - contract address
   */
  getBytecode = async (
    address: string,
    blockNumber?: number,
  ): Promise<string> => {
    address = getAddress(address);

    return this.executeWithCircuitBreaker(
      async (rpc) => {
        if (!rpc.provider) {
          return { tryNext: true };
        }

        logDebug('Fetching bytecode', {
          address,
          blockNumber,
          maskedProviderUrl: rpc.maskedUrl,
          chainId: this.chainId,
        });

        const bytecode = await this.callProviderWithTimeout(
          rpc.provider.getCode(address, blockNumber),
          rpc.maskedUrl,
        );
        logInfo('Fetched bytecode', {
          address,
          blockNumber,
          bytecodeLength: bytecode.length,
          bytecodeStart: bytecode.slice(0, 32),
          maskedProviderUrl: rpc.maskedUrl,
          chainId: this.chainId,
        });
        return { result: bytecode };
      },
      `getBytecode(${address}${blockNumber ? ` at block ${blockNumber}` : ''})`,
    );
  };

  getBlock = async (blockNumber: number, preFetchTxs = true) => {
    return this.executeWithCircuitBreaker(async (rpc) => {
      if (!rpc.provider) {
        return { tryNext: true };
      }

      const block = await this.callProviderWithTimeout(
        rpc.provider.getBlock(blockNumber, preFetchTxs),
        rpc.maskedUrl,
      );
      if (block) {
        logInfo('Fetched block', {
          blockNumber,
          blockTimestamp: block.timestamp,
          maskedProviderUrl: rpc.maskedUrl,
          chainId: this.chainId,
        });
      } else {
        logInfo('Block not published yet', {
          blockNumber,
          maskedProviderUrl: rpc.maskedUrl,
          chainId: this.chainId,
        });
      }
      return { result: block };
    }, `getBlock(${blockNumber})`);
  };

  getBlockNumber = async () => {
    return this.executeWithCircuitBreaker(async (rpc) => {
      if (!rpc.provider) {
        return { tryNext: true };
      }

      const blockNumber = await this.callProviderWithTimeout(
        rpc.provider.getBlockNumber(),
        rpc.maskedUrl,
      );
      logInfo('Fetched eth_blockNumber', {
        blockNumber,
        maskedProviderUrl: rpc.maskedUrl,
        chainId: this.chainId,
      });
      return { result: blockNumber };
    }, 'getBlockNumber');
  };

  getStorageAt = async (address: string, position: number | string) => {
    return this.executeWithCircuitBreaker(async (rpc) => {
      if (!rpc.provider) {
        return { tryNext: true };
      }

      const data = await this.callProviderWithTimeout(
        rpc.provider.getStorage(address, position),
        rpc.maskedUrl,
      );
      logInfo('Fetched eth_getStorageAt', {
        address,
        position,
        maskedProviderUrl: rpc.maskedUrl,
        chainId: this.chainId,
      });
      return { result: data };
    }, `getStorageAt(${address}, ${position})`);
  };

  call = async (transaction: { to: string; data: string }) => {
    return this.executeWithCircuitBreaker(async (rpc) => {
      if (!rpc.provider) {
        return { tryNext: true };
      }

      const callResult = await this.callProviderWithTimeout(
        rpc.provider.call(transaction),
        rpc.maskedUrl,
      );
      logInfo('Fetched eth_call result', {
        tx: transaction,
        maskedProviderUrl: rpc.maskedUrl,
        chainId: this.chainId,
      });
      return { result: callResult };
    }, `call(${transaction.to})`);
  };

  getContractCreationBytecodeAndReceipt = async (
    address: string,
    transactionHash: string,
    creatorTx?: TransactionResponse,
    onchainRuntimeBytecode?: string,
  ): Promise<{
    creationBytecode: string;
    txReceipt: TransactionReceipt;
  }> => {
    const txReceipt = await this.getTxReceipt(transactionHash);
    if (!creatorTx) creatorTx = await this.getTx(transactionHash);

    let creationBytecode;
    // Compare case-insensitively: the receipt's contractAddress is checksummed
    // on some RPCs, while the caller may pass a lowercase address, and a pure
    // `!==` would spuriously reject a genuine match.
    if (
      txReceipt.contractAddress !== null &&
      txReceipt.contractAddress.toLowerCase() === address.toLowerCase()
    ) {
      // The tx deployed this contract directly, so its input data is the creation bytecode
      creationBytecode = creatorTx.data;
      logDebug(`Contract ${address} created directly by the transaction`);
    } else {
      // The contract was created by an internal CREATE: either the tx called a factory
      // (contractAddress === null), or the tx deployed another contract whose constructor
      // created this one (contractAddress set but different, https://github.com/argotorg/sourcify/issues/2932).
      // Both need traces, which also check that the tx actually created this contract
      // and not a random one (https://github.com/argotorg/sourcify/issues/887).
      if (!this.traceSupport) {
        if (txReceipt.contractAddress !== null) {
          throw new Error(
            `Transaction ${transactionHash} directly created contract ${txReceipt.contractAddress}, not the contract being verified ${address}. Either the transaction hash is wrong or the contract was created by an internal transaction, which can't be checked because chain ${this.chainId} doesn't have trace support`,
          );
        }
        throw new Error(
          `No trace support for chain ${this.chainId}. No other method to get the creation bytecode`,
        );
      }
      logDebug(
        `Contract ${address} not created directly by the transaction, fetching traces`,
      );
      const {
        creationBytecode: factoryCreationBytecode,
        deployedRuntimeBytecode,
      } = await this.getCreationDataForFactory(transactionHash, address);
      // An address can get new code after its contract is removed.
      // Then this tx did not create the contract that is at the address now.
      const currentRuntimeBytecode =
        onchainRuntimeBytecode ?? (await this.getBytecode(address));
      if (
        deployedRuntimeBytecode.toLowerCase() !==
        currentRuntimeBytecode.toLowerCase()
      ) {
        throw new Error(
          `Transaction ${transactionHash} deployed different code at ${address} than the code that is at this address now`,
        );
      }
      creationBytecode = factoryCreationBytecode;
    }

    logInfo('Fetched creation bytecode', {
      address,
      transactionHash,
      bytecodeLength: creationBytecode.length,
      bytecodeStart: creationBytecode.slice(0, 32),
      chainId: this.chainId,
    });
    return {
      creationBytecode,
      txReceipt,
    };
  };
}
