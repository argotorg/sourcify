import type {
  CompilationLanguage,
  VerificationExport,
  VyperSettings,
} from "@ethereum-sourcify/lib-sourcify";
import logger from "../../../common/logger";
import type { StorageService, WStorageService } from "../StorageService";
import { WStorageIdentifiers } from "./identifiers";
import type { Database } from "../utils/Database";
import type { SourcifyDatabaseService } from "./SourcifyDatabaseService";
import type { ExternalVerification, Tables } from "../utils/database-util";
import type {
  ApiExternalVerification,
  ApiExternalVerifications,
} from "../../types";

export type EtherscanVerifyApiIdentifiers =
  | WStorageIdentifiers.EtherscanVerify
  | WStorageIdentifiers.BlockscoutVerify
  | WStorageIdentifiers.RoutescanVerify;

const DEFAULT_ETHERSCAN_CHAINLIST_ENDPOINT =
  "https://api.etherscan.io/v2/chainlist";
const DEFAULT_BLOCKSCOUT_CHAINLIST_ENDPOINT =
  "https://chains.blockscout.com/api/chains";
// Blockscout PRO API gateway, see https://docs.blockscout.com/devs/pro-api
const BLOCKSCOUT_PRO_API_URL = "https://api.blockscout.com/v2/api";
const VERIFIER_ALREADY_VERIFIED = "VERIFIER_ALREADY_VERIFIED";
// Explorers can return long HTML error pages. Keep the stored error short.
const MAX_ERROR_RESPONSE_BODY_LENGTH = 500;
// Time limit of one chain list request. The server waits for these requests
// at startup, so a slow explorer must not block it.
const CHAINLIST_REQUEST_TIMEOUT_MS = 5000;
// If the chain list could not be loaded at startup, a background timer tries
// again in this interval until a load succeeds.
const CHAINLIST_RETRY_INTERVAL_MS = 5 * 60 * 1000;
const ROUTESCAN_CHAINLIST_ENDPOINTS = [
  {
    workspace: "mainnet",
    endpoint: "https://api.routescan.io/v2/network/mainnet/evm/all/blockchains",
  },
  {
    workspace: "testnet",
    endpoint: "https://api.routescan.io/v2/network/testnet/evm/all/blockchains",
  },
] as const;
const ROUTESCAN_API_URL_TEMPLATE =
  "https://api.routescan.io/v2/network/${WORKSPACE}/evm/${CHAIN_ID}/etherscan/api";

const ROUTESCAN_EXPLORER_URL_TEMPLATE =
  "https://routescan.io/address/${ADDRESS}";

type ChainApiUrls = Record<string, string>;

// The logger does not print Error.cause, so the reason goes in the message
const describeError = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

interface EtherscanChainApiResult {
  result?: {
    chainid?: string;
    apiurl?: string;
    status?: number;
    blockexplorer?: string;
  }[];
}

interface VerifierInformation {
  apiUrls: ChainApiUrls;
  explorerUrls: ChainApiUrls;
}

const fetchEtherscanInformation = async (): Promise<VerifierInformation> => {
  const targetEndpoint = DEFAULT_ETHERSCAN_CHAINLIST_ENDPOINT;
  let response: Response;

  try {
    response = await fetch(targetEndpoint, {
      signal: AbortSignal.timeout(CHAINLIST_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(
      `Failed to fetch Etherscan chain list from ${targetEndpoint}: ${describeError(error)}`,
    );
  }

  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `Failed to load Etherscan chain list (${response.status}): ${body}`,
    );
  }

  const payload = (await response.json()) as EtherscanChainApiResult;

  if (!Array.isArray(payload.result)) {
    throw new Error("Invalid Etherscan chain list payload");
  }

  const apiUrls: Record<string, string> = {};
  const explorerUrls: Record<string, string> = {};

  for (const entry of payload.result) {
    if (!entry || entry.status !== 1) continue;
    if (!entry.chainid || !entry.apiurl || !entry.blockexplorer) continue;

    try {
      const parsedUrl = new URL(entry.apiurl);
      parsedUrl.hash = "";
      apiUrls[entry.chainid] = parsedUrl.toString();
    } catch (error) {
      logger.warn("Skipping invalid Etherscan API URL", {
        entry,
        error,
      });
    }

    try {
      const parsedUrl = new URL(entry.blockexplorer);
      parsedUrl.hash = "";
      explorerUrls[entry.chainid] =
        `${parsedUrl.toString()}/address/\${ADDRESS}`;
    } catch (error) {
      logger.warn("Skipping invalid Etherscan API URL", {
        entry,
        error,
      });
    }
  }

  if (Object.keys(apiUrls).length === 0) {
    throw new Error(
      "Etherscan chain list did not contain any usable endpoints",
    );
  }

  return {
    apiUrls,
    explorerUrls,
  };
};

interface BlockscoutChainApiResult {
  [chainId: string]: {
    explorers?: { url?: string; hostedBy?: string }[];
  };
}

const fetchBlockscoutInformation = async (): Promise<VerifierInformation> => {
  let response: Response;
  const endpoint = DEFAULT_BLOCKSCOUT_CHAINLIST_ENDPOINT;
  try {
    response = await fetch(endpoint, {
      signal: AbortSignal.timeout(CHAINLIST_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(
      `Failed to fetch Blockscout chain list from ${endpoint}: ${describeError(error)}`,
    );
  }
  if (!response.ok) {
    const body = await response.text();
    throw new Error(
      `Failed to load Blockscout chain list (${response.status}): ${body}`,
    );
  }
  const payload = (await response.json()) as BlockscoutChainApiResult;
  const apiUrls: Record<string, string> = {};
  const explorerUrls: Record<string, string> = {};
  for (const [chainId, chainData] of Object.entries(payload)) {
    const explorers = chainData?.explorers;
    if (!Array.isArray(explorers)) continue;
    const blockscoutExplorer = explorers.find((explorer) => explorer.url);
    if (!blockscoutExplorer?.url) continue;
    try {
      const explorerUrl = new URL(blockscoutExplorer.url);
      // The API key is in the query string, never send it over plain HTTP
      explorerUrl.protocol = "https:";
      explorerUrl.pathname = explorerUrl.pathname.replace(/\/$/, "") + "/api";
      explorerUrl.search = "";
      explorerUrl.hash = "";
      apiUrls[chainId] = explorerUrl.toString();
      explorerUrls[chainId] = `${blockscoutExplorer.url}/address/\${ADDRESS}`;
    } catch (error) {
      logger.warn("Skipping invalid Blockscout explorer URL", {
        chainId,
        explorer: blockscoutExplorer,
        error,
      });
    }
  }
  if (Object.keys(apiUrls).length === 0) {
    throw new Error(
      "Blockscout chain list did not contain any usable endpoints",
    );
  }
  return {
    apiUrls,
    explorerUrls,
  };
};

interface RoutescanChainApiResult {
  items: {
    chainId: string | number;
    evmChainId: string | number;
    // False for chains that Routescan shows in its explorer but does not
    // serve in its Etherscan-compatible API (e.g. Base, OP Mainnet). The API
    // answers "chain not supported" to each submission for these chains.
    publicApi?: boolean;
  }[];
}

const fetchRoutescanInformation = async (): Promise<VerifierInformation> => {
  const apiUrls: ChainApiUrls = {};
  const explorerUrls: Record<string, string> = {};

  for (const { workspace, endpoint } of ROUTESCAN_CHAINLIST_ENDPOINTS) {
    let response: Response;

    try {
      response = await fetch(endpoint, {
        signal: AbortSignal.timeout(CHAINLIST_REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      throw new Error(
        `Failed to fetch Routescan chain list for ${workspace} from ${endpoint}: ${describeError(error)}`,
      );
    }

    if (!response.ok) {
      const body = await response.text();
      throw new Error(
        `Failed to load Routescan chain list for ${workspace} (${response.status}): ${body}`,
      );
    }

    const payload = (await response.json()) as RoutescanChainApiResult;

    if (!Array.isArray(payload.items)) {
      throw new Error(
        `Invalid Routescan chain list payload for workspace ${workspace}`,
      );
    }

    for (const entry of payload.items) {
      if (entry == null) continue;

      const { chainId, evmChainId, publicApi } = entry;

      // Items without the flag are kept. The chain config generator in
      // sourcifyeth/sourcify-chains skips them (publicApi !== true), and the
      // difference is deliberate. If Routescan renames or removes the field,
      // the generator run fails and a person looks at it. The server has no
      // such step: skipping every chain here would stop all Routescan
      // submissions. Keeping them only brings back the rejected submissions.
      if (publicApi === false) continue;

      if (
        chainId === undefined ||
        chainId === null ||
        evmChainId === undefined ||
        evmChainId === null
      ) {
        logger.warn("Skipping Routescan entry missing required fields", {
          workspace,
          entry,
        });
        continue;
      }

      try {
        const url = new URL(
          ROUTESCAN_API_URL_TEMPLATE.replace(
            "${WORKSPACE}",
            encodeURIComponent(workspace),
          ).replace("${CHAIN_ID}", encodeURIComponent(String(chainId))),
        );
        url.search = "";
        url.hash = "";

        // The mainnet list is read first and takes precedence, as in the
        // chain config generator
        if (apiUrls[String(evmChainId)]) continue;
        apiUrls[String(evmChainId)] = url.toString();
        explorerUrls[String(evmChainId)] =
          `${ROUTESCAN_EXPLORER_URL_TEMPLATE}?chainid=${String(chainId)}`;
      } catch (error) {
        logger.warn("Skipping invalid Routescan API URL", {
          workspace,
          entry,
          error,
        });
      }
    }
  }

  if (Object.keys(apiUrls).length === 0) {
    throw new Error(
      "Routescan chain list did not contain any usable endpoints",
    );
  }

  return {
    apiUrls,
    explorerUrls,
  };
};

const buildFailedRequestError = async (
  prefix: string,
  response: Response,
): Promise<Error> => {
  const responseText = await response.text();
  const body =
    responseText.length > MAX_ERROR_RESPONSE_BODY_LENGTH
      ? `${responseText.slice(0, MAX_ERROR_RESPONSE_BODY_LENGTH).replace(/[\uD800-\uDBFF]$/, "")}... [truncated, ${responseText.length} characters in total]`
      : responseText;
  return new Error(`${prefix} (${response.status}): ${body}`);
};

interface EtherscanRpcResponse {
  status: "0" | "1";
  message: string;
  result: string;
}

export const buildJobExternalVerificationsObject = (
  storageService: StorageService,
  externalVerification: Tables.VerificationJob["external_verification"],
  chainId: string,
  address: string,
  verificationJobId: string,
): ApiExternalVerifications => {
  if (!externalVerification) {
    return {};
  }
  return Object.keys(externalVerification).reduce((verifiersData, verifier) => {
    const verifierIdentifier = verifier as EtherscanVerifyApiIdentifiers;
    const verifierService = storageService.wServices[verifierIdentifier] as
      EtherscanVerifyApiService | undefined;
    const verifierData = externalVerification[verifierIdentifier];
    if (!verifierData) {
      return verifiersData;
    }

    let statusUrl;
    let contractApiUrl;
    if (
      verifierData.verificationId &&
      // We need to handle the special case for a blockscout already verified contract
      verifierData.verificationId !== VERIFIER_ALREADY_VERIFIED
    ) {
      try {
        const statusApiBaseUrl = verifierService?.getApiUrl(
          "checkverifystatus",
          parseInt(chainId),
        );
        if (statusApiBaseUrl) {
          statusUrl = `${statusApiBaseUrl}&guid=${encodeURIComponent(verifierData.verificationId)}`;
        }

        const contractApiBaseUrl = verifierService?.getApiUrl(
          "getabi",
          parseInt(chainId),
        );
        if (contractApiBaseUrl) {
          contractApiUrl = `${contractApiBaseUrl}&address=${address}`;
        }
      } catch (error) {
        // Cannot generate url
      }
    }

    let explorerUrl;
    if (verifierData.verificationId) {
      try {
        const apiBaseUrl = verifierService?.getExplorerUrl(parseInt(chainId));
        if (apiBaseUrl) {
          explorerUrl = apiBaseUrl.replace(
            "${ADDRESS}",
            encodeURIComponent(address),
          );
        }
      } catch (error) {
        // Cannot generate url
      }
    }

    const externalVerifications: ApiExternalVerification = {
      verificationId: verifierData.verificationId,
      error: verifierData.error,
      statusUrl,
      explorerUrl,
      contractApiUrl,
    };

    switch (verifier) {
      case WStorageIdentifiers.EtherscanVerify:
        verifiersData.etherscan = externalVerifications;
        break;
      case WStorageIdentifiers.BlockscoutVerify:
        verifiersData.blockscout = externalVerifications;
        break;
      case WStorageIdentifiers.RoutescanVerify:
        verifiersData.routescan = externalVerifications;
        break;
      default:
        logger.warn("Unknown external verifier found", {
          verifier,
          verificationJobId,
        });
        break;
    }
    return verifiersData;
  }, {} as ApiExternalVerifications);
};

export interface EtherscanVerifyApiServiceOptions {
  chainInformation?: {
    /** Mapping of chainId to the explorer API base URL */
    apiUrls?: ChainApiUrls;
    /** Mapping of chainId to the explorer URL */
    explorerUrls?: ChainApiUrls;
  };
  /** Optional mapping of chainId to API keys */
  apiKeys?: Record<string, string>;
  /** Optional fallback API key when chain-specific key is missing */
  defaultApiKey?: string;
  /**
   * Blockscout PRO API gateway settings. Only used by the BlockscoutVerify
   * service. Solidity submissions for the listed chains go to the gateway
   * with the PRO API key instead of the instance API URL. Vyper standard
   * JSON input verification is not available on the gateway and keeps the
   * instance API URL.
   */
  blockscoutProApi?: {
    apiKey?: string;
    chainIds?: string[];
  };
}

export class EtherscanVerifyApiService implements WStorageService {
  IDENTIFIER: EtherscanVerifyApiIdentifiers;
  private database: Database;

  private readonly options: Required<EtherscanVerifyApiServiceOptions>;
  private readonly abortController: AbortController;
  // True while the last chain list load failed
  private chainListLoadFailed = false;
  // Runs while the chain list could not be loaded (see init)
  private chainListRetryTimer?: NodeJS.Timeout;

  constructor(
    identifier: EtherscanVerifyApiIdentifiers,
    sourcifyDatabaseService: SourcifyDatabaseService,
    options?: EtherscanVerifyApiServiceOptions,
  ) {
    this.IDENTIFIER = identifier;
    this.database = sourcifyDatabaseService.database;
    this.options = {
      chainInformation: options?.chainInformation || {},
      apiKeys: options?.apiKeys || {},
      defaultApiKey: options?.defaultApiKey || "",
      blockscoutProApi: options?.blockscoutProApi || {},
    };
    this.abortController = new AbortController();
  }

  async init(): Promise<boolean> {
    if (
      !this.options.chainInformation ||
      Object.keys(this.options.chainInformation).length === 0
    ) {
      await this.loadChainInformation();
      if (this.chainListLoadFailed) this.startChainListRetry();
    }
    return true;
  }

  /**
   * Without this, an instance that started during a short explorer outage
   * submits nothing to this explorer for its whole life. The timer runs in
   * the background, so submissions and lookups never wait for a load.
   */
  private startChainListRetry(): void {
    let loading = false;
    this.chainListRetryTimer = setInterval(async () => {
      if (loading) return;
      loading = true;
      try {
        await this.loadChainInformation();
      } finally {
        loading = false;
      }
      if (!this.chainListLoadFailed) this.stopChainListRetry();
    }, CHAINLIST_RETRY_INTERVAL_MS);
    // The timer alone must not keep the process alive
    this.chainListRetryTimer.unref();
  }

  private stopChainListRetry(): void {
    clearInterval(this.chainListRetryTimer);
    this.chainListRetryTimer = undefined;
  }

  private async loadChainInformation(): Promise<void> {
    let fetchChainInformation: () => Promise<VerifierInformation>;
    switch (this.IDENTIFIER) {
      case WStorageIdentifiers.EtherscanVerify:
        fetchChainInformation = fetchEtherscanInformation;
        break;
      case WStorageIdentifiers.BlockscoutVerify:
        fetchChainInformation = fetchBlockscoutInformation;
        break;
      case WStorageIdentifiers.RoutescanVerify:
        fetchChainInformation = fetchRoutescanInformation;
        break;
      default:
        // A programming mistake, not a failed download: keep it an error
        throw new Error(`Unsupported verifier: ${this.IDENTIFIER}`);
    }

    // The explorers are optional targets. A chain list that cannot be
    // loaded must not stop the server (#3081). Without its list, the
    // service submits nothing to this explorer until a later attempt
    // succeeds (see startChainListRetry).
    try {
      const { apiUrls, explorerUrls } = await fetchChainInformation();
      this.options.chainInformation.apiUrls = apiUrls;
      this.options.chainInformation.explorerUrls = explorerUrls;
      if (this.chainListLoadFailed) {
        logger.info("Loaded the explorer chain list after a failed attempt", {
          identifier: this.IDENTIFIER,
        });
      }
      this.chainListLoadFailed = false;
    } catch (error) {
      // A failed retry has its own message: the startup message is the
      // signal that an instance started without the list.
      if (this.chainListLoadFailed) {
        logger.warn("Failed again to load the explorer chain list", {
          identifier: this.IDENTIFIER,
          error,
        });
      } else {
        logger.error(
          "Failed to load the explorer chain list. No verification is submitted to this explorer",
          { identifier: this.IDENTIFIER, error },
        );
      }
      this.chainListLoadFailed = true;
    }
  }

  async close(): Promise<void> {
    this.stopChainListRetry();
    this.abortController.abort();
  }

  async storeVerification(
    verification: VerificationExport,
    jobData?: {
      verificationId: string;
      finishTime: Date;
    },
  ): Promise<void> {
    if (
      verification.compilation.language === "Vyper" &&
      this.IDENTIFIER === WStorageIdentifiers.RoutescanVerify
    ) {
      logger.info(
        `${this.IDENTIFIER} does not support Etherscan API Vyper contract verification`,
        {
          chainId: verification.chainId,
          address: verification.address,
        },
      );
      throw new Error(
        `${this.IDENTIFIER} does not support Etherscan API Vyper contract verification`,
      );
    }

    const submissionContext = {
      identifier: this.IDENTIFIER,
      chainId: verification.chainId,
      address: verification.address,
    };

    const apiBaseUrl = this.getApiBaseUrl(verification.chainId);
    if (!apiBaseUrl) {
      logger.debug(
        "No Etherscan API endpoint configured for chain",
        submissionContext,
      );
      return;
    }

    // Special handling for Blockscout Vyper verification
    // Blockscout uses a different endpoint and payload for Vyper contracts
    if (
      this.IDENTIFIER === WStorageIdentifiers.BlockscoutVerify &&
      verification.compilation.language === "Vyper"
    ) {
      await this.handleBlockscoutVyperVerification(
        verification,
        apiBaseUrl,
        submissionContext,
        jobData,
      );
      return;
    }

    const response = await this.sendVerificationWithRetry(
      (...args) => this.submitVerification(...args),
      verification,
      apiBaseUrl,
      submissionContext,
      jobData,
    );

    // Handle the "already verified" case for Blockscout and Etherscan by storing
    // { verificationId: "VERIFIER_ALREADY_VERIFIED" }
    if (
      (this.IDENTIFIER === WStorageIdentifiers.BlockscoutVerify &&
        response.result === "Smart-contract already verified.") ||
      (this.IDENTIFIER === WStorageIdentifiers.EtherscanVerify &&
        response.result === "Contract source code already verified")
    ) {
      await this.storeExternalVerificationResult(jobData, {
        verificationId: VERIFIER_ALREADY_VERIFIED,
      });
      return;
    }

    // Record the result of the failed submission by storing the error message
    if (response.status !== "1" || response.message !== "OK") {
      logger.warn("Explorer rejected verification submission", {
        ...submissionContext,
        verificationJobId: jobData?.verificationId,
        error: response.result,
      });
      await this.storeExternalVerificationResult(jobData, {
        error: response.result,
      });
      return;
    }

    logger.info("Submitted verification successfully to explorer", {
      ...submissionContext,
      receiptId: response.result,
      verificationJobId: jobData?.verificationId,
    });

    // Record the result of the successful submission
    await this.storeExternalVerificationResult(jobData, {
      verificationId: response.result,
    });
  }

  private async storeExternalVerificationResult(
    jobData:
      | {
          verificationId: string;
          finishTime: Date;
        }
      | undefined,
    response: ExternalVerification,
  ): Promise<void> {
    if (!jobData?.verificationId) {
      return;
    }
    // Record the result of the successful submission
    try {
      await this.database.upsertExternalVerification(
        jobData.verificationId,
        this.IDENTIFIER,
        response,
      );
    } catch (error) {
      logger.error("Failed to record external verification receipt", {
        verificationJobId: jobData.verificationId,
        error,
      });
    }
  }

  private async submitVerification(
    verification: VerificationExport,
    apiBaseUrl: string,
    submissionContext: {
      identifier: string;
      chainId: number;
      address: string;
    },
    jobData?: {
      verificationId: string;
      finishTime: Date;
    },
  ): Promise<EtherscanRpcResponse> {
    try {
      const url = this.buildApiUrl(
        apiBaseUrl,
        "verifysourcecode",
        verification.chainId,
      );
      const body = this.buildVerificationPayload(verification);

      const response = await fetch(url, {
        method: "POST",
        body,
      });

      if (!response.ok) {
        throw await buildFailedRequestError(
          "Explorer verification request failed",
          response,
        );
      }

      return (await response.json()) as EtherscanRpcResponse;
    } catch (error: any) {
      await this.storeExternalVerificationResult(jobData, {
        error: error.message,
      });
      logger.error("Failed to submit verification to explorer", {
        ...submissionContext,
        apiBaseUrl,
        error,
      });
      throw error;
    }
  }

  private async sendVerificationWithRetry(
    submissionFunction: typeof this.submitVerification,
    verification: VerificationExport,
    apiBaseUrl: string,
    submissionContext: {
      identifier: string;
      chainId: number;
      address: string;
    },
    jobData?: {
      verificationId: string;
      finishTime: Date;
    },
  ): Promise<EtherscanRpcResponse> {
    const MAX_RETRIES = 6;
    const RETRY_DELAY_MS = 5000;

    let response = await submissionFunction(
      verification,
      apiBaseUrl,
      submissionContext,
      jobData,
    );

    // Case in which Etherscan explorer hasn't indexed the contract yet
    let retries = 0;
    while (
      (response.message.startsWith("Unable to locate ContractCode at") ||
        response.message.startsWith("Address is not a smart-contract") ||
        response.message.startsWith("The address is not a smart contract")) &&
      retries < MAX_RETRIES
    ) {
      retries += 1;
      logger.info(
        "Explorer has not indexed the contract yet; retrying verification submission",
        {
          ...submissionContext,
          attempt: retries,
          MAX_RETRIES,
        },
      );
      try {
        await this.cancellableDelay(RETRY_DELAY_MS);
      } catch (error) {
        // Delay was cancelled due to service shutdown
        logger.info("Verification retry cancelled due to service shutdown", {
          ...submissionContext,
        });
        throw error;
      }
      response = await submissionFunction(
        verification,
        apiBaseUrl,
        submissionContext,
        jobData,
      );
    }

    return response;
  }

  private async submitBlockscoutVyperVerification(
    verification: VerificationExport,
    apiBaseUrl: string,
    submissionContext: {
      identifier: string;
      chainId: number;
      address: string;
    },
    jobData?: {
      verificationId: string;
      finishTime: Date;
    },
  ): Promise<EtherscanRpcResponse> {
    try {
      const url = this.buildBlockscoutVyperUrl(
        apiBaseUrl,
        verification.address,
      );
      const body = this.buildBlockscoutVyperPayload(verification);

      const response = await fetch(url, {
        method: "POST",
        body,
      });

      if (!response.ok) {
        throw await buildFailedRequestError(
          "Blockscout Vyper verification request failed",
          response,
        );
      }

      return (await response.json()) as EtherscanRpcResponse;
    } catch (error: any) {
      await this.storeExternalVerificationResult(jobData, {
        error: error.message,
      });
      logger.error("Blockscout Vyper verification request failed", {
        ...submissionContext,
        apiBaseUrl,
        error,
      });
      throw error;
    }
  }

  private async handleBlockscoutVyperVerification(
    verification: VerificationExport,
    apiBaseUrl: string,
    submissionContext: {
      identifier: string;
      chainId: number;
      address: string;
    },
    jobData?: {
      verificationId: string;
      finishTime: Date;
    },
  ): Promise<void> {
    const response = await this.sendVerificationWithRetry(
      (...args) => this.submitBlockscoutVyperVerification(...args),
      verification,
      apiBaseUrl,
      submissionContext,
      jobData,
    );

    // Blockscout does not return a verification ID,
    // so we use a fixed string to indicate a successful submission
    if (response.message === "Smart-contract verification started") {
      await this.storeExternalVerificationResult(jobData, {
        verificationId: "BLOCKSCOUT_VYPER_SUBMITTED",
      });
    } else {
      await this.storeExternalVerificationResult(jobData, {
        error: response.message,
      });
    }
    logger.info("Submitted verification to explorer", {
      ...submissionContext,
      receiptId: response.message,
    });
  }

  private buildVerificationPayload(verification: VerificationExport): FormData {
    const formData = new FormData();
    formData.append(
      "codeformat",
      this.getCodeFormat(verification.compilation.language),
    );
    formData.append("sourceCode", this.buildStandardJsonInput(verification));
    formData.append("contractaddress", verification.address);
    formData.append("contractname", this.buildContractName(verification));
    formData.append("compilerversion", this.getCompilerVersion(verification));

    const constructorArgs = this.getConstructorArguments(verification);
    formData.append("constructorArguements", constructorArgs || "");

    if (verification.compilation.language === "Vyper") {
      const vyperOptimization = this.getVyperOptimizationFlag(verification);
      formData.append("optimizationUsed", vyperOptimization ? "1" : "0");
    }

    return formData;
  }

  private buildBlockscoutVyperPayload(
    verification: VerificationExport,
  ): FormData {
    const formData = new FormData();
    formData.append(
      "compiler_version",
      `v${verification.compilation.compilerVersion}`,
    );
    formData.append("license_type", "");
    formData.append(
      "evm_version",
      verification.compilation.jsonInput.settings?.evmVersion || "default",
    );

    const standardJsonInput = this.buildStandardJsonInput(verification);
    formData.append(
      "files[0]",
      new Blob([standardJsonInput], {
        type: "application/json",
      }),
      "vyper-standard-input.json",
    );

    return formData;
  }

  private buildStandardJsonInput(verification: VerificationExport): string {
    const sources: Record<string, { content: string }> = {};
    for (const [path, content] of Object.entries(
      verification.compilation.sources,
    )) {
      sources[path] = { content };
    }

    const jsonInput = {
      language: verification.compilation.language,
      sources,
      settings: verification.compilation.jsonInput.settings || {},
    };

    return JSON.stringify(jsonInput);
  }

  // The PRO API does not offer Vyper standard JSON input verification.
  // This always uses the instance url, also on PRO API chains.
  private buildBlockscoutVyperUrl(apiBaseUrl: string, address: string): string {
    const url = new URL(apiBaseUrl);
    const basePath = url.pathname.replace(/\/+$/, "");
    const normalizedAddress = address.toLowerCase();
    const fullPath =
      `${basePath}/v2/smart-contracts/${normalizedAddress}/verification/via/vyper-standard-input`.replace(
        /\/{2,}/g,
        "/",
      );

    url.pathname = fullPath.startsWith("/") ? fullPath : `/${fullPath}`;
    url.search = "";
    url.hash = "";

    return url.toString();
  }

  private buildContractName(verification: VerificationExport): string {
    const target = verification.compilation.compilationTarget;
    return `${target.path}:${target.name}`;
  }

  private getCompilerVersion(verification: VerificationExport): string {
    const version = verification.compilation.compilerVersion;

    if (verification.compilation.language === "Vyper") {
      return `vyper:${version.split("+")[0]}`;
    }
    return version.startsWith("v") ? version : `v${version}`;
  }

  private getConstructorArguments(
    verification: VerificationExport,
  ): string | null {
    const constructorArgs =
      verification.transformations?.creation?.values?.constructorArguments;
    if (!constructorArgs) {
      return null;
    }
    return constructorArgs.replace(/^0x/i, "");
  }

  public getExplorerUrl(chainId: number): string | undefined {
    const key = String(chainId);
    return this.options.chainInformation?.explorerUrls?.[key];
  }

  public getApiUrl(action: string, chainId: number): string | undefined {
    const apiBaseUrl = this.getApiBaseUrl(chainId);
    if (!apiBaseUrl) {
      return undefined;
    }
    return this.buildApiUrl(apiBaseUrl, action, chainId, false);
  }

  private buildApiUrl(
    apiBaseUrl: string,
    action: string,
    chainId: number,
    includeApiKey = true,
  ): string {
    // The PRO API needs the key for each request. Public urls keep the instance url.
    const proApiKey = includeApiKey
      ? this.getBlockscoutProApiKey(chainId)
      : undefined;
    if (proApiKey) {
      const url = new URL(BLOCKSCOUT_PRO_API_URL);
      url.searchParams.set("module", "contract");
      url.searchParams.set("action", action);
      url.searchParams.set("chain_id", String(chainId));
      url.searchParams.set("apikey", proApiKey);
      return url.toString();
    }

    const url = new URL(apiBaseUrl);

    url.searchParams.set("module", "contract");
    url.searchParams.set("action", action);
    url.searchParams.set("chainid", String(chainId));

    if (includeApiKey) {
      const apiKey = this.getApiKey(chainId);
      if (apiKey) {
        if (url.protocol !== "https:") {
          logger.warn("Not attaching the API key to a non-HTTPS API URL", {
            chainId,
            apiBaseUrl,
          });
        } else {
          url.searchParams.set("apikey", apiKey);
        }
      }
    }

    return url.toString();
  }

  private getApiBaseUrl(chainId: number): string | undefined {
    const key = String(chainId);
    return this.options.chainInformation?.apiUrls?.[key];
  }

  /**
   * Returns the PRO API key when this is the Blockscout service, the key is
   * set and the chain is served by the PRO API gateway.
   */
  private getBlockscoutProApiKey(chainId: number): string | undefined {
    if (this.IDENTIFIER !== WStorageIdentifiers.BlockscoutVerify) {
      return undefined;
    }
    const { apiKey, chainIds } = this.options.blockscoutProApi;
    if (!apiKey || !chainIds?.includes(String(chainId))) {
      return undefined;
    }
    return apiKey;
  }

  private getApiKey(chainId: number): string | undefined {
    const key = String(chainId);
    const specificKey = this.options.apiKeys[key];
    if (specificKey) {
      return specificKey;
    }
    if (this.options.defaultApiKey) {
      return this.options.defaultApiKey;
    }
    return undefined;
  }

  private getCodeFormat(language: CompilationLanguage): string {
    if (language === "Vyper") {
      return "vyper-standard-json-input";
    }
    return "solidity-standard-json-input";
  }

  private getVyperOptimizationFlag(verification: VerificationExport): boolean {
    if (verification.compilation.language !== "Vyper") {
      return false;
    }

    const settings = verification.compilation.jsonInput
      .settings as VyperSettings;

    const optimize = settings?.optimize;

    if (typeof optimize === "string") {
      return optimize === "none" ? false : true;
    }

    if (typeof optimize === "boolean") {
      return optimize;
    }

    return false;
  }

  private async cancellableDelay(ms: number): Promise<void> {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(resolve, ms);
      const onAbort = () => {
        clearTimeout(timeout);
        reject(new Error("Delay cancelled"));
      };
      this.abortController.signal.addEventListener("abort", onAbort, {
        once: true,
      });
    });
  }
}
