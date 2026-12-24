import Piscina from "piscina";
import type {
  SourcifyChainInstance,
  SourcifyChainMap,
  AnyCompilation,
  SolidityCompilation,
  VyperCompilation,
} from "@ethereum-sourcify/lib-sourcify";
import {
  Verification,
  SourcifyLibError,
  CompilationError,
  isSolarVersion,
  SourcifyChain,
  SolidityMetadataContract,
  useAllSourcesAndReturnCompilation,
  EtherscanUtils,
  getLibSourcifyLoggerLevel,
} from "@ethereum-sourcify/lib-sourcify";
import { resolve } from "path";
import { ChainRepository } from "../../../sourcify-chain-repository";
import { SolcLocal } from "../compiler/local/SolcLocal";
import { VyperLocal } from "../compiler/local/VyperLocal";
import { FeLocal } from "../compiler/local/FeLocal";
import { SolarLocal } from "../compiler/local/SolarLocal";
import { v4 as uuidv4 } from "uuid";
import { getCreatorTx } from "../utils/contract-creation-util";
import type {
  ImmutableProxyExport,
  VerifyErrorExport,
  VerifyFromEtherscanInput,
  VerifyFromJsonInput,
  VerifyFromMetadataInput,
  VerifyOutput,
  VerificationWorkerInput,
  VerifySimilarityInput,
} from "./workerTypes";
import logger, { setLogLevel } from "../../../common/logger";
import { asyncLocalStorage } from "../../../common/async-context";
import SourcifyChainMock from "../utils/SourcifyChainMock";
import { createPreRunCompilationFromStoredCandidate } from "../utils/database-util";
import { createCompilationFromJsonInput } from "../utils/compilation";
import { detectImmutableProxy } from "../utils/proxy-contract-util";

export const filename = resolve(__filename);

let chainRepository: ChainRepository;
let solc: SolcLocal;
let vyper: VyperLocal;
let fe: FeLocal;
let solar: SolarLocal;
const initWorker = () => {
  if (chainRepository && solc && vyper && fe && solar) {
    return;
  }

  setLogLevel(Piscina.workerData.logLevel || "info");

  if (Piscina.workerData.ipfsGateway) {
    SolidityMetadataContract.setGlobalIpfsGateway(
      Piscina.workerData.ipfsGateway,
    );
  }

  if (Piscina.workerData.rpcTimeout) {
    SourcifyChain.setGlobalRpcTimeout(Piscina.workerData.rpcTimeout);
  }

  logger.info("Verification worker lib-sourcify config", {
    ipfsGatewayUrl: SolidityMetadataContract.getGlobalIpfsGateway().url,
    rpcTimeout: SourcifyChain.getGlobalRpcTimeout(),
    logLevel: getLibSourcifyLoggerLevel(),
  });

  const sourcifyChainInstanceMap = Piscina.workerData
    .sourcifyChainInstanceMap as { [chainId: string]: SourcifyChainInstance };

  const sourcifyChainMap = Object.entries(sourcifyChainInstanceMap).reduce(
    (acc, [chainId, chain]) => {
      acc[chainId] = new SourcifyChain(chain);
      return acc;
    },
    {} as SourcifyChainMap,
  );

  chainRepository = new ChainRepository(sourcifyChainMap);
  solc = new SolcLocal(
    Piscina.workerData.solcRepoPath,
    Piscina.workerData.solJsonRepoPath,
    Piscina.workerData.compilerTimeoutMs,
  );
  vyper = new VyperLocal(
    Piscina.workerData.vyperRepoPath,
    Piscina.workerData.compilerTimeoutMs,
  );
  fe = new FeLocal(
    Piscina.workerData.feRepoPath,
    Piscina.workerData.compilerTimeoutMs,
  );
  solar = new SolarLocal(
    Piscina.workerData.solarRepoPath,
    Piscina.workerData.compilerTimeoutMs,
  );
};

async function runWorkerFunctionWithContext<T extends VerificationWorkerInput>(
  workerFunction: (input: T) => Promise<VerifyOutput>,
  input: T,
): Promise<VerifyOutput> {
  initWorker();
  // We need to inject the traceId for the logger here since the worker is running in its own thread.
  const context = { traceId: input.traceId };
  return asyncLocalStorage.run(context, workerFunction, input);
}

export async function verifyFromJsonInput(
  input: VerifyFromJsonInput,
): Promise<VerifyOutput> {
  return runWorkerFunctionWithContext(_verifyFromJsonInput, input);
}

export async function verifyFromMetadata(
  input: VerifyFromMetadataInput,
): Promise<VerifyOutput> {
  return runWorkerFunctionWithContext(_verifyFromMetadata, input);
}

export async function verifyFromEtherscan(
  input: VerifyFromEtherscanInput,
): Promise<VerifyOutput> {
  return runWorkerFunctionWithContext(_verifyFromEtherscan, input);
}

export async function verifySimilarity(
  input: VerifySimilarityInput,
): Promise<VerifyOutput> {
  return runWorkerFunctionWithContext(_verifySimilarity, input);
}

// An immutable proxy has no source of its own, so nothing is compiled for it
async function findImmutableProxy({
  chainId,
  address,
  skipImmutableProxyDetection,
}: {
  chainId: string;
  address: string;
  skipImmutableProxyDetection?: boolean;
}): Promise<ImmutableProxyExport | undefined> {
  if (skipImmutableProxyDetection) {
    return undefined;
  }
  try {
    const onchainRuntimeBytecode =
      await chainRepository.sourcifyChainMap[chainId].getBytecode(address);
    const immutableProxy = await detectImmutableProxy(
      onchainRuntimeBytecode,
      address,
    );
    return immutableProxy
      ? { ...immutableProxy, onchainRuntimeBytecode }
      : undefined;
  } catch (error: any) {
    // The verification reports an unreachable RPC with its own error code
    logger.debug("Could not check for an immutable proxy", {
      chainId,
      address,
      error: error?.message,
    });
    return undefined;
  }
}

async function _verifyFromJsonInput(
  input: VerifyFromJsonInput,
): Promise<VerifyOutput> {
  const {
    chainId,
    address,
    jsonInput,
    compilerVersion,
    compilationTarget,
    creationTransactionHash,
  } = input;

  const immutableProxyExport = await findImmutableProxy(input);
  if (immutableProxyExport) {
    return { immutableProxyExport };
  }

  let compilation: AnyCompilation;
  try {
    compilation = createCompilationFromJsonInput(
      { solc, vyper, fe, solar },
      compilerVersion,
      jsonInput,
      compilationTarget,
    );
  } catch (error: any) {
    return {
      errorExport: createErrorExport(error),
    };
  }

  if (!compilation) {
    return {
      errorExport: {
        customCode: "unsupported_language",
        errorId: uuidv4(),
      },
    };
  }

  const sourcifyChain = chainRepository.sourcifyChainMap[chainId];
  const foundCreationTxHash =
    creationTransactionHash ||
    (await getCreatorTx(sourcifyChain, address)) ||
    undefined;

  const verification = new Verification(
    compilation,
    sourcifyChain,
    address,
    foundCreationTxHash,
  );

  try {
    await verification.verify();
  } catch (error: any) {
    return {
      errorExport: createErrorExport(error, verification),
    };
  }

  return {
    verificationExport: verification.export(),
  };
}

async function _verifyFromMetadata(
  input: VerifyFromMetadataInput,
): Promise<VerifyOutput> {
  const { chainId, address, metadata, sources, creationTransactionHash } =
    input;

  const immutableProxyExport = await findImmutableProxy(input);
  if (immutableProxyExport) {
    return { immutableProxyExport };
  }

  const sourcesList = Object.entries(sources).map(([path, content]) => ({
    path,
    content,
  }));
  // Solar is only supported with a standard JSON input for now
  if (isSolarVersion(metadata.compiler.version)) {
    return {
      errorExport: createErrorExport(
        new CompilationError({ code: "unsupported_compiler_version" }),
      ),
    };
  }
  const metadataContract = new SolidityMetadataContract(metadata, sourcesList);

  let compilation: SolidityCompilation;
  try {
    // Includes fetching missing sources
    compilation = await metadataContract.createCompilation(solc);
  } catch (error: any) {
    return {
      errorExport: createErrorExport(error),
    };
  }

  const sourcifyChain = chainRepository.sourcifyChainMap[chainId];
  const foundCreationTxHash =
    creationTransactionHash ||
    (await getCreatorTx(sourcifyChain, address)) ||
    undefined;

  let verification = new Verification(
    compilation,
    sourcifyChain,
    address,
    foundCreationTxHash,
  );

  try {
    await verification.verify();
  } catch (error: any) {
    if (error.code !== "extra_file_input_bug") {
      return {
        errorExport: createErrorExport(error, verification),
      };
    }

    logger.info("Found extra-file-input-bug", {
      contract: metadataContract.name,
      chainId,
      address,
    });

    const sourcesBuffer = sourcesList.map(({ path, content }) => ({
      path,
      buffer: Buffer.from(content),
    }));
    const compilationWithAllSources = await useAllSourcesAndReturnCompilation(
      compilation,
      sourcesBuffer,
    );
    verification = new Verification(
      compilationWithAllSources,
      sourcifyChain,
      address,
      foundCreationTxHash,
    );

    try {
      await verification.verify();
    } catch (allSourcesError: any) {
      return {
        errorExport: createErrorExport(allSourcesError, verification),
      };
    }
  }

  return {
    verificationExport: verification.export(),
  };
}

async function _verifyFromEtherscan(
  input: VerifyFromEtherscanInput,
): Promise<VerifyOutput> {
  const { chainId, address, etherscanResult } = input;

  const immutableProxyExport = await findImmutableProxy(input);
  if (immutableProxyExport) {
    return { immutableProxyExport };
  }

  let compilation: SolidityCompilation | VyperCompilation;
  try {
    compilation = await EtherscanUtils.getCompilationFromEtherscanResult(
      etherscanResult,
      solc,
      vyper,
    );
  } catch (error: any) {
    return {
      errorExport: createErrorExport(error),
    };
  }

  return _verifyFromJsonInput({
    chainId,
    address,
    jsonInput: compilation.jsonInput,
    compilerVersion: compilation.compilerVersion,
    compilationTarget: compilation.compilationTarget,
    // Checked above
    skipImmutableProxyDetection: true,
  });
}

async function _verifySimilarity({
  chainId,
  address,
  runtimeBytecode,
  creationData,
  candidates,
}: VerifySimilarityInput): Promise<VerifyOutput> {
  const resolvedCreatorTxHash = creationData.creationTransactionHash;

  const mockChain = new SourcifyChainMock(
    {
      onchain_runtime_code: runtimeBytecode,
      onchain_creation_code: creationData.creationBytecode,
      deployer: creationData.deployer,
      block_number: creationData.blockNumber,
      transaction_index: creationData.txIndex,
      transaction_hash: resolvedCreatorTxHash,
    },
    Number(chainId),
    address,
  );

  for (const candidate of candidates) {
    let compilation;
    try {
      compilation = createPreRunCompilationFromStoredCandidate(
        { solc, vyper, fe, solar },
        candidate,
      );
    } catch (error: any) {
      logger.warn("Failed to create compilation from similarity candidate", {
        chainId,
        address: address,
        error: error.message,
      });
      continue;
    }

    const verification = new Verification(
      compilation,
      mockChain,
      address,
      resolvedCreatorTxHash,
    );

    try {
      await verification.verify();
    } catch (error: any) {
      if (error instanceof SourcifyLibError) {
        logger.debug("Similarity candidate verification failed", {
          chainId,
          address: address,
          error: error.code,
        });
        continue;
      }

      logger.warn("Unexpected error during similarity candidate verification", {
        chainId,
        address: address,
        error: error?.message,
      });
      throw new Error(
        `Unexpected error during similarity candidate verification: ${error.message}`,
      );
    }

    const { runtimeMatch, creationMatch } = verification.status;

    if (runtimeMatch !== null || creationMatch !== null) {
      logger.info("Similarity verification matched candidate", {
        chainId,
        address: address,
      });
      return {
        verificationExport: verification.export(),
      };
    }
  }

  return {
    errorExport: {
      customCode: "no_similar_match_found",
      errorId: uuidv4(),
      errorData: undefined,
    },
  };
}

function createErrorExport(
  error: Error,
  verification?: Verification,
): VerifyErrorExport {
  if (!(error instanceof SourcifyLibError)) {
    // If the error is not a SourcifyLibError, the server reached an unexpected state.
    // Let the VerificationService log and handle it.
    throw error;
  }

  // Use VerificationExport to get bytecodes as it does not throw when accessing properties
  const verificationExport = verification?.export();

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { chainId, address, ...jobErrorData } = error.data;

  return {
    customCode: error.code,
    errorId: uuidv4(),
    errorData: Object.keys(jobErrorData).length > 0 ? jobErrorData : undefined,
    onchainRuntimeCode: verificationExport?.onchainRuntimeBytecode,
    onchainCreationCode: verificationExport?.onchainCreationBytecode,
    recompiledRuntimeCode: verificationExport?.compilation.runtimeBytecode,
    recompiledCreationCode: verificationExport?.compilation.creationBytecode,
    creationTransactionHash: verificationExport?.deploymentInfo.txHash,
  };
}
