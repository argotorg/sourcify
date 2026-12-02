import { StatusCodes } from "http-status-codes";
import type { Services } from "../../services/services";
import logger from "../../../common/logger";
import type { Request } from "express";
import type {
  ProxyResolution,
  TypedResponse,
  VerifiedContract,
  VerifiedContractMinimal,
} from "../../types";
import { getAddress } from "ethers";
import type { Implementation } from "../../services/utils/proxy-contract-util";
import {
  detectAndResolveProxy,
  matchImmutableProxyStub,
} from "../../services/utils/proxy-contract-util";
import type { ChainRepository } from "../../../sourcify-chain-repository";
import { v4 as uuidv4 } from "uuid";
import type { Field } from "../../services/utils/database-util";

interface ListContractsRequest extends Request {
  params: {
    chainId: string;
  };
  query: {
    limit?: string;
    sort?: string;
    afterMatchId?: string;
  };
}

type ListContractsResponse = TypedResponse<{
  results: VerifiedContractMinimal[];
}>;

export async function listContractsEndpoint(
  req: ListContractsRequest,
  res: ListContractsResponse,
) {
  logger.debug("listContractsEndpoint", {
    chainId: req.params.chainId,
    limit: req.query.limit,
    sort: req.query.sort,
    afterMatchId: req.query.afterMatchId,
  });
  const services = req.app.get("services") as Services;

  const resultsObject = await services.storage.performServiceOperation(
    "getContractsByChainId",
    [
      req.params.chainId,
      parseInt(req.query.limit || "200"),
      req.query.sort === "desc" || !req.query.sort,
      req.query.afterMatchId,
    ],
  );

  res.status(StatusCodes.OK).json(resultsObject);
}

interface GetContractRequest extends Request {
  params: {
    chainId: string;
    address: string;
  };
  query: {
    fields?: string;
    omit?: string;
  };
}

type GetContractResponse = TypedResponse<VerifiedContract>;

export async function getContractEndpoint(
  req: GetContractRequest,
  res: GetContractResponse,
) {
  logger.debug("getContractEndpoint", {
    chainId: req.params.chainId,
    address: req.params.address,
    fields: req.query.fields,
    omit: req.query.omit,
  });
  const services = req.app.get("services") as Services;
  const chainRepository = req.app.get("chainRepository") as ChainRepository;

  const fields = req.query.fields?.split(",") as Field[];
  const omit = req.query.omit?.split(",") as Field[];

  const contract = await services.storage.performServiceOperation(
    "getContract",
    [req.params.chainId, req.params.address, fields, omit],
  );

  if (!contract.match) {
    res.status(StatusCodes.NOT_FOUND).json(contract);
    return;
  }

  // A stored immutable proxy has its proxyResolution from the database.
  // TODO:
  // For the other proxies, the proxy detection will be integrated into the verification process,
  // and the proxy detection result will be stored in the database.
  // When we have this, we will only need to resolve the implementation address here,
  // and don't need to query the onchain runtime bytecode.
  if (
    contract.proxyResolution?.followed === undefined &&
    ((fields && fields.includes("proxyResolution")) ||
      (omit && !omit.includes("proxyResolution")))
  ) {
    let proxyResolution: ProxyResolution;

    try {
      const sourcifyChain =
        chainRepository.supportedChainMap[req.params.chainId];
      const { onchainCreationBytecode, onchainRuntimeBytecode } =
        contract.proxyResolution!;
      const proxyDetectionResult = await detectAndResolveProxy(
        // An immutable proxy stub shows only in the runtime bytecode
        matchImmutableProxyStub(onchainRuntimeBytecode!)
          ? onchainRuntimeBytecode!
          : onchainCreationBytecode || onchainRuntimeBytecode!,
        req.params.address,
        sourcifyChain,
      );

      const implementations = await Promise.all(
        proxyDetectionResult.implementations.map(
          async ({ address: implementationAddress }) => {
            implementationAddress = getAddress(implementationAddress);
            const implementation: Implementation = {
              address: implementationAddress,
            };

            const implementationContract =
              await services.storage.performServiceOperation("getContract", [
                req.params.chainId,
                implementationAddress,
                ["compilation.name"],
                undefined,
              ]);
            if (implementationContract.compilation?.name) {
              implementation.name = implementationContract.compilation.name;
            }
            return implementation;
          },
        ),
      );

      proxyResolution = { ...proxyDetectionResult, implementations };
    } catch (error) {
      proxyResolution = {
        proxyResolutionError: {
          customCode: "proxy_resolution_error",
          message:
            "Error while running proxy detection and implementation resolution",
          errorId: uuidv4(),
        },
      };
      logger.error("Error detecting and resolving proxy", {
        chainId: req.params.chainId,
        address: req.params.address,
        error,
      });
    }

    contract.proxyResolution = proxyResolution;
  }

  res.status(StatusCodes.OK).json(contract);
}

interface GetContractAllChainsRequest extends Request {
  params: {
    address: string;
  };
}

type GetContractAllChainsResponse = TypedResponse<{
  results: VerifiedContractMinimal[];
}>;

export async function getContractAllChainsEndpoint(
  req: GetContractAllChainsRequest,
  res: GetContractAllChainsResponse,
) {
  logger.debug("getContractAllChainsEndpoint", {
    address: req.params.address,
  });
  const services = req.app.get("services") as Services;
  const chainRepository = req.app.get("chainRepository") as ChainRepository;
  const resultsObject = await services.storage.performServiceOperation(
    "getContractsAllChains",
    [req.params.address],
  );

  // Filter out results for chains marked as hidden so they don't appear
  // in endpoints that return a list of chains without an explicit chainId request.
  resultsObject.results = resultsObject.results.filter((result) => {
    const chain = chainRepository.sourcifyChainMap[String(result.chainId)];
    return !chain?.hidden;
  });

  if (resultsObject.results.length === 0) {
    res.status(StatusCodes.NOT_FOUND).json(resultsObject);
    return;
  }

  res.status(StatusCodes.OK).json(resultsObject);
}
