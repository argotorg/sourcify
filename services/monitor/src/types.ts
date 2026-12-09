import type { TraceSupport } from "@ethereum-sourcify/lib-sourcify";
import type DecentralizedStorageFetcher from "./DecentralizedStorageFetcher";

export type KnownDecentralizedStorageFetchers = {
  [type in DecentralizedStorageOrigin]?: DecentralizedStorageFetcher;
};

export type DecentralizedStorageOrigin = "ipfs" | "bzzr1" | "bzzr0";

type DecentralizedStorageTypes = "ipfs" | "swarm";

export type GatewayFetcherConfig = {
  url: string;
  timeout: number;
  interval: number;
  retries: number;
  headers?: HeadersInit;
};

export type DecentralizedStorageConfig = Partial<GatewayFetcherConfig> & {
  enabled: boolean;
  gateways: Array<string | Partial<GatewayFetcherConfig>>;
};

export type DecentralizedStorageConfigMap = {
  [K in DecentralizedStorageTypes]?: DecentralizedStorageConfig;
};

export type ChainMonitorConfig = Partial<DefatultChainMonitorConfig>;

export type DefatultChainMonitorConfig = {
  startBlock?: number; // undefined defaults to latest block
  blockInterval: number;
  blockIntervalFactor: number;
  blockIntervalUpperLimit: number;
  blockIntervalLowerLimit: number;
  bytecodeInterval: number;
  bytecodeNumberOfTries: number;
  traceInterval: number;
  traceNumberOfTries: number;
  traceDelay: number;
  startRetryInterval: number; // wait in ms before the first retry after a failed start. Doubles after each failure.
  startRetryMaxInterval: number; // upper limit in ms for the wait between start retries
};

export type MonitorConfig = {
  decentralizedStorages: DecentralizedStorageConfigMap;
  sourcifyServerURLs: string[];
  defaultChainConfig: DefatultChainMonitorConfig;
  similarityVerification: SimilarityVerificationConfig;
  monitorFactories?: boolean; // gets overwritten by .env if set
  chainConfigs?: {
    [chainId: number]: ChainMonitorConfig;
  };
};

export interface SimilarityVerificationConfig {
  requestDelay?: number;
}

export type PassedMonitorConfig = Partial<MonitorConfig>;

export type RpcObject = {
  type: "ApiKey";
  url: string;
  apiKeyEnvName: string;
  subDomainEnvName?: string;
  traceSupport?: TraceSupport;
};

export type MonitorChain = {
  name: string;
  title?: string;
  chainId: number;
  rpc: Array<string | RpcObject>;
};
