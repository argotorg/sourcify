import chai, { expect } from "chai";
import chaiHttp from "chai-http";
import config from "config";
import { LocalChainFixture } from "../helpers/LocalChainFixture";
import {
  verifyFromJsonInput,
  verifyFromMetadata,
  verifySimilarity,
} from "../../src/server/services/workers/verificationWorker";
import Sinon from "sinon";
import Piscina from "piscina";
import { LOCAL_CHAINS } from "../../src/sourcify-chains";
import {
  SolidityCompilation,
  SolarCompilation,
  SourcifyChain,
  type SourcifyChainInstance,
  type SolidityJsonInput,
  type SoliditySettings,
  type SolarJsonInput,
} from "@ethereum-sourcify/lib-sourcify";
import { getAddress } from "ethers";
import type { VerifyOutput } from "../../src/server/services/workers/workerTypes";
import type { DeploymentInfo } from "../helpers/helpers";
import { deployFromAbiAndBytecodeForCreatorTxHash } from "../helpers/helpers";
import type { JobErrorData } from "../../src/server/services/utils/database-util";
import { SolcLocal } from "../../src/server/services/compiler/local/SolcLocal";
import { SolarLocal } from "../../src/server/services/compiler/local/SolarLocal";
import type {
  SolidityOutput,
  OutputError,
} from "@ethereum-sourcify/lib-sourcify";
import type { SimilarityCandidate } from "../../src/server/types";
import type { VerificationErrorCode } from "../../src/server/apiv2/errors";

chai.use(chaiHttp);

describe("verificationWorker", function () {
  const chainFixture = new LocalChainFixture();
  const piscinaSandbox = Sinon.createSandbox();
  const defaultRpcTimeout = SourcifyChain.getGlobalRpcTimeout();
  const workerRpcTimeout = 30000;

  before(async () => {
    const sourcifyChainInstanceMap = LOCAL_CHAINS.reduce(
      (acc, chain) => {
        acc[chain.chainId.toString()] = chain.getSourcifyChainObj();
        return acc;
      },
      {} as Record<string, SourcifyChainInstance>,
    );
    piscinaSandbox.stub(Piscina, "workerData").value({
      sourcifyChainInstanceMap,
      solcRepoPath: config.get("solcRepo"),
      solJsonRepoPath: config.get("solJsonRepo"),
      vyperRepoPath: config.get("vyperRepo"),
      solarRepoPath: config.get("solarRepo"),
      rpcTimeout: workerRpcTimeout,
    });
    piscinaSandbox.spy(SourcifyChain, "setGlobalRpcTimeout");
  });

  after(() => {
    piscinaSandbox.restore();
    SourcifyChain.setGlobalRpcTimeout(defaultRpcTimeout);
  });

  const assertVerificationExport = (result: VerifyOutput) => {
    expect(result).to.not.have.property("errorResponse");
    const contractPath = Object.keys(
      chainFixture.defaultContractMetadataObject.settings.compilationTarget,
    )[0];
    const contractName = Object.values(
      chainFixture.defaultContractMetadataObject.settings.compilationTarget,
    )[0];
    const compilerSettings = {
      ...chainFixture.defaultContractMetadataObject.settings,
    } as unknown as SoliditySettings;
    compilerSettings.outputSelection = {
      [contractPath]: {
        [contractName]: [
          "abi",
          "devdoc",
          "userdoc",
          "storageLayout",
          "transientStorageLayout",
          "evm.legacyAssembly",
          "evm.bytecode.object",
          "evm.bytecode.sourceMap",
          "evm.bytecode.linkReferences",
          "evm.bytecode.generatedSources",
          "evm.deployedBytecode.object",
          "evm.deployedBytecode.sourceMap",
          "evm.deployedBytecode.linkReferences",
          "evm.deployedBytecode.immutableReferences",
          "evm.methodIdentifiers",
          "metadata",
        ],
      },
    };
    delete (compilerSettings as any).compilationTarget;
    expect(result).to.deep.equal({
      verificationExport: {
        address: chainFixture.defaultContractAddress,
        chainId: parseInt(chainFixture.chainId),
        status: {
          runtimeMatch: "perfect",
          creationMatch: "perfect",
        },
        onchainRuntimeBytecode:
          chainFixture.defaultContractArtifact.deployedBytecode,
        onchainCreationBytecode: chainFixture.defaultContractArtifact.bytecode,
        transformations: {
          runtime: {
            list: [],
            values: {},
          },
          creation: {
            list: [],
            values: {},
          },
        },
        deploymentInfo: {
          blockNumber: chainFixture.defaultContractBlockNumber,
          txIndex: chainFixture.defaultContractTxIndex,
          deployer: getAddress(chainFixture.localSigner.address),
          txHash: chainFixture.defaultContractCreatorTx,
        },
        libraryMap: {
          runtime: {},
          creation: {},
        },
        compilation: {
          language: chainFixture.defaultContractMetadataObject.language,
          compilationTarget: {
            path: contractPath,
            name: contractName,
          },
          compilerVersion:
            chainFixture.defaultContractMetadataObject.compiler.version,
          sources: {
            [Object.keys(
              chainFixture.defaultContractMetadataObject.sources,
            )[0]]: chainFixture.defaultContractSource.toString(),
          },
          compilerOutput: {
            sources: { [contractPath]: { id: 0 } },
          },
          contractCompilerOutput: {
            abi: chainFixture.defaultContractMetadataObject.output.abi,
            userdoc: chainFixture.defaultContractMetadataObject.output.userdoc,
            devdoc: chainFixture.defaultContractMetadataObject.output.devdoc,
            storageLayout: chainFixture.defaultContractArtifact.storageLayout,
            transientStorageLayout: undefined,
            evm: {
              bytecode: {
                sourceMap: chainFixture.defaultContractArtifact.sourceMap,
                linkReferences:
                  chainFixture.defaultContractArtifact.linkReferences,
              },
              deployedBytecode: {
                sourceMap:
                  chainFixture.defaultContractArtifact.deployedSourceMap,
                linkReferences:
                  chainFixture.defaultContractArtifact.deployedLinkReferences,
              },
              methodIdentifiers: {
                "retrieve()": "2e64cec1",
                "store(uint256)": "6057361d",
              },
            },
          },
          runtimeBytecode:
            chainFixture.defaultContractArtifact.deployedBytecode,
          creationBytecode: chainFixture.defaultContractArtifact.bytecode,
          runtimeBytecodeCborAuxdata:
            chainFixture.defaultContractArtifact.deployedCborAuxdata,
          creationBytecodeCborAuxdata:
            chainFixture.defaultContractArtifact.cborAuxdata,
          immutableReferences:
            chainFixture.defaultContractArtifact.immutableReferences,
          metadata: chainFixture.defaultContractMetadataObject,
          // The fixture metadata is ASCII only, so the compiler's text is equal
          // to its JSON.stringify form.
          metadataText: JSON.stringify(
            chainFixture.defaultContractMetadataObject,
          ),
          jsonInput: {
            settings: compilerSettings,
          },
          // Asserting against itself as we don't know how long the compilation took
          compilationTime:
            result.verificationExport?.compilation?.compilationTime,
        },
      },
    });
  };

  const assertErrorResponse = (
    result: VerifyOutput,
    code: VerificationErrorCode,
    data?: JobErrorData,
  ) => {
    expect(result).to.not.have.property("verificationExport");
    expect(result).to.have.property("errorExport");
    expect(result.errorExport).to.deep.include({
      customCode: code,
      errorData: data,
    });
  };

  describe("initWorker", function () {
    it("should set the RPC timeout from workerData", async () => {
      // The first worker call runs initWorker.
      await verifySimilarity({
        chainId: chainFixture.chainId,
        address: chainFixture.defaultContractAddress,
        runtimeBytecode: chainFixture.defaultContractArtifact.deployedBytecode,
        creationData: {},
        candidates: [],
      });

      Sinon.assert.calledWith(
        SourcifyChain.setGlobalRpcTimeout as Sinon.SinonSpy,
        workerRpcTimeout,
      );
      expect(SourcifyChain.getGlobalRpcTimeout()).to.equal(workerRpcTimeout);
    });
  });

  describe("verifyFromJsonInput", function () {
    it("should verify a Solidity contract", async () => {
      const compilationTarget = {
        path: Object.keys(
          chainFixture.defaultContractMetadataObject.settings.compilationTarget,
        )[0],
        name: Object.values(
          chainFixture.defaultContractMetadataObject.settings.compilationTarget,
        )[0],
      };
      const result = await verifyFromJsonInput({
        chainId: chainFixture.chainId,
        address: chainFixture.defaultContractAddress,
        jsonInput: chainFixture.defaultContractJsonInput,
        compilerVersion:
          chainFixture.defaultContractMetadataObject.compiler.version,
        compilationTarget,
        creationTransactionHash: chainFixture.defaultContractCreatorTx,
      });

      assertVerificationExport(result);
    });

    it("should fetch the creation transaction hash if not provided", async () => {
      const compilationTarget = {
        path: Object.keys(
          chainFixture.defaultContractMetadataObject.settings.compilationTarget,
        )[0],
        name: Object.values(
          chainFixture.defaultContractMetadataObject.settings.compilationTarget,
        )[0],
      };
      const result = await verifyFromJsonInput({
        chainId: chainFixture.chainId,
        address: chainFixture.defaultContractAddress,
        jsonInput: chainFixture.defaultContractJsonInput,
        compilerVersion:
          chainFixture.defaultContractMetadataObject.compiler.version,
        compilationTarget,
      });

      assertVerificationExport(result);
    });

    it("should return an errorResponse if the compiler returns an error", async () => {
      const compilationTarget = {
        path: Object.keys(
          chainFixture.defaultContractMetadataObject.settings.compilationTarget,
        )[0],
        name: Object.values(
          chainFixture.defaultContractMetadataObject.settings.compilationTarget,
        )[0],
      };
      const jsonInput = structuredClone(chainFixture.defaultContractJsonInput);
      // Introduce a syntax error in the source code
      // @ts-ignore
      jsonInput.sources[compilationTarget.path].content = jsonInput.sources[
        compilationTarget.path
      ].content.replace("contract", "contrat");

      const result = await verifyFromJsonInput({
        chainId: chainFixture.chainId,
        address: chainFixture.defaultContractAddress,
        jsonInput,
        compilerVersion:
          chainFixture.defaultContractMetadataObject.compiler.version,
        compilationTarget,
        creationTransactionHash: chainFixture.defaultContractCreatorTx,
      });

      assertErrorResponse(result, "compiler_error", {
        compilerErrors: [
          {
            component: "general",
            errorCode: "2314",
            formattedMessage:
              "ParserError: Expected ';' but got '{'\n --> project:/contracts/Storage.sol:9:17:\n  |\n9 | contrat Storage {\n  |                 ^\n\n",
            message: "Expected ';' but got '{'",
            severity: "error",
            sourceLocation: {
              end: 158,
              file: "project:/contracts/Storage.sol",
              start: 157,
            },
            type: "ParserError",
          },
        ] as OutputError[],
        compilerErrorMessage: undefined,
      });
    });
  });

  describe("verifyFromMetadata", function () {
    it("should verify a contract", async () => {
      const sources = {
        [Object.keys(chainFixture.defaultContractMetadataObject.sources)[0]]:
          chainFixture.defaultContractSource.toString(),
      };
      const result = await verifyFromMetadata({
        chainId: chainFixture.chainId,
        address: chainFixture.defaultContractAddress,
        metadata: chainFixture.defaultContractMetadataObject,
        sources,
        creationTransactionHash: chainFixture.defaultContractCreatorTx,
      });

      assertVerificationExport(result);
    });

    it("should fetch the creation transaction hash if not provided", async () => {
      const sources = {
        [Object.keys(chainFixture.defaultContractMetadataObject.sources)[0]]:
          chainFixture.defaultContractSource.toString(),
      };
      const result = await verifyFromMetadata({
        chainId: chainFixture.chainId,
        address: chainFixture.defaultContractAddress,
        metadata: chainFixture.defaultContractMetadataObject,
        sources,
      });

      assertVerificationExport(result);
    });

    it("should fetch a missing file from IPFS", async () => {
      const result = await verifyFromMetadata({
        chainId: chainFixture.chainId,
        address: chainFixture.defaultContractAddress,
        metadata: chainFixture.defaultContractMetadataObject,
        sources: {},
        creationTransactionHash: chainFixture.defaultContractCreatorTx,
      });

      assertVerificationExport(result);
    });

    it("should return an errorResponse if the metadata validation fails", async () => {
      // Uses the modified source which doesn't match the hash in metadata
      const sourcePath = Object.keys(
        chainFixture.defaultContractMetadataObject.sources,
      )[0];
      const sources = {
        [sourcePath]: chainFixture.defaultContractModifiedSource.toString(),
      };
      const metadata = structuredClone(
        chainFixture.defaultContractMetadataObject,
      );
      metadata.sources[sourcePath].content =
        chainFixture.defaultContractModifiedSource.toString();

      const result = await verifyFromMetadata({
        chainId: chainFixture.chainId,
        address: chainFixture.defaultContractAddress,
        metadata,
        sources,
        creationTransactionHash: chainFixture.defaultContractCreatorTx,
      });

      assertErrorResponse(result, "missing_or_invalid_source", {
        invalidSources: [sourcePath],
        missingSources: [],
      });
    });

    it("should return an errorResponse if missing sources cannot be fetched", async () => {
      const result = await verifyFromMetadata({
        chainId: chainFixture.chainId,
        address: chainFixture.defaultContractAddress,
        // This metadata includes a modified IPFS hash that cannot be fetched
        metadata: chainFixture.defaultContractMetadataWithModifiedIpfsHash,
        sources: {},
        creationTransactionHash: chainFixture.defaultContractCreatorTx,
      });

      assertErrorResponse(result, "missing_source", {
        missingSources: Object.keys(
          chainFixture.defaultContractMetadataObject.sources,
        ),
      });
    });

    describe("solc v0.6.12 and v0.7.0 extra files in compilation causing metadata match but bytecode mismatch", function () {
      // Deploy the test contract locally
      // Contract from https://explorer.celo.org/address/0x923182024d0Fa5dEe59E3c3db5e2eeD23728D3C3/contracts
      let deploymentInfo: DeploymentInfo;

      before(async () => {
        const bytecodeMismatchArtifact = (
          await import("../sources/artifacts/extraFilesBytecodeMismatch.json")
        ).default;
        deploymentInfo = await deployFromAbiAndBytecodeForCreatorTxHash(
          chainFixture.localSigner,
          bytecodeMismatchArtifact.abi,
          bytecodeMismatchArtifact.bytecode,
        );
      });

      it("should fail if extra-file-input-bug is detected and not all sources are provided", async () => {
        const hardhatOutput =
          await import("../sources/hardhat-output/extraFilesBytecodeMismatch-onlyMetadata.json");

        const sources = Object.entries(hardhatOutput.input.sources).reduce(
          (acc, [path, source]) => {
            acc[path] = source.content;
            return acc;
          },
          {} as Record<string, string>,
        );
        const metadata = JSON.parse(
          hardhatOutput.output.contracts[
            "contracts/protocol/lendingpool/LendingPool.sol"
          ].LendingPool.metadata,
        );
        const result = await verifyFromMetadata({
          chainId: chainFixture.chainId,
          address: deploymentInfo.contractAddress,
          metadata,
          sources,
          creationTransactionHash: deploymentInfo.txHash,
        });

        assertErrorResponse(result, "extra_file_input_bug");
      });

      it("should verify with all input files if extra-file-input-bug is detected", async () => {
        const hardhatOutput =
          await import("../sources/hardhat-output/extraFilesBytecodeMismatch.json");

        const sources = Object.entries(hardhatOutput.input.sources).reduce(
          (acc, [path, source]) => {
            acc[path] = source.content;
            return acc;
          },
          {} as Record<string, string>,
        );
        const metadata = JSON.parse(
          hardhatOutput.output.contracts[
            "contracts/protocol/lendingpool/LendingPool.sol"
          ].LendingPool.metadata,
        );
        const result = await verifyFromMetadata({
          chainId: chainFixture.chainId,
          address: deploymentInfo.contractAddress,
          metadata,
          sources,
          creationTransactionHash: deploymentInfo.txHash,
        });

        expect(result).to.not.have.property("errorResponse");
        expect(result).to.have.property("verificationExport");
        expect(result.verificationExport).to.deep.include({
          address: deploymentInfo.contractAddress,
          chainId: parseInt(chainFixture.chainId),
          status: {
            runtimeMatch: "perfect",
            creationMatch: "perfect",
          },
        });
      });
    });
  });

  describe("verifySimilarity", function () {
    let solcLocal: SolcLocal;
    let stdJsonInput: SolidityJsonInput;
    let stdJsonOutput: SolidityOutput;
    let compilationTargetPath: string;
    let compilationTargetName: string;

    const createCandidate = (
      overrides: Partial<SimilarityCandidate> = {},
    ): SimilarityCandidate => {
      return {
        std_json_input: structuredClone(stdJsonInput),
        std_json_output: structuredClone(stdJsonOutput),
        version: chainFixture.defaultContractMetadataObject.compiler.version,
        fully_qualified_name: `${compilationTargetPath}:${compilationTargetName}`,
        creation_cbor_auxdata:
          chainFixture.defaultContractArtifact.cborAuxdata || {},
        runtime_cbor_auxdata:
          chainFixture.defaultContractArtifact.deployedCborAuxdata || {},
        metadata: structuredClone(chainFixture.defaultContractMetadataObject),
        ...overrides,
      };
    };

    before(async () => {
      solcLocal = new SolcLocal(
        (Piscina.workerData as any).solcRepoPath,
        (Piscina.workerData as any).solJsonRepoPath,
      );
      const compilationTarget =
        chainFixture.defaultContractMetadataObject.settings.compilationTarget;
      compilationTargetPath = Object.keys(compilationTarget)[0];
      compilationTargetName = (compilationTarget as Record<string, string>)[
        compilationTargetPath
      ];
      const solidityCompilation = new SolidityCompilation(
        solcLocal,
        chainFixture.defaultContractMetadataObject.compiler.version,
        chainFixture.defaultContractJsonInput,
        {
          path: compilationTargetPath,
          name: compilationTargetName,
        },
      );
      await solidityCompilation.compile();
      stdJsonInput = structuredClone(solidityCompilation.jsonInput);
      stdJsonOutput = structuredClone(
        solidityCompilation.compilerOutput as SolidityOutput,
      );
    });

    it("should verify using a matching candidate", async () => {
      const result = await verifySimilarity({
        chainId: chainFixture.chainId,
        address: chainFixture.defaultContractAddress,
        runtimeBytecode: chainFixture.defaultContractArtifact.deployedBytecode,
        creationData: {
          creationTransactionHash: chainFixture.defaultContractCreatorTx,
          creationBytecode: chainFixture.defaultContractArtifact.bytecode,
          deployer: getAddress(chainFixture.localSigner.address),
          blockNumber: chainFixture.defaultContractBlockNumber,
          txIndex: chainFixture.defaultContractTxIndex,
        },
        candidates: [createCandidate()],
      });

      assertVerificationExport(result);
    });

    it("should skip failing candidates and verify with a later match", async () => {
      const failingOutput = structuredClone(stdJsonOutput);
      const failingContract =
        failingOutput.contracts[compilationTargetPath][compilationTargetName];
      const runtimeObject = failingContract.evm.deployedBytecode
        .object as string;
      const flippedRuntimeObject =
        runtimeObject.slice(0, -1) + (runtimeObject.endsWith("0") ? "1" : "0");
      failingContract.evm.deployedBytecode.object = flippedRuntimeObject;

      const result = await verifySimilarity({
        chainId: chainFixture.chainId,
        address: chainFixture.defaultContractAddress,
        runtimeBytecode: chainFixture.defaultContractArtifact.deployedBytecode,
        creationData: {
          creationTransactionHash: chainFixture.defaultContractCreatorTx,
          creationBytecode: chainFixture.defaultContractArtifact.bytecode,
          deployer: getAddress(chainFixture.localSigner.address),
          blockNumber: chainFixture.defaultContractBlockNumber,
          txIndex: chainFixture.defaultContractTxIndex,
        },
        candidates: [
          createCandidate({ std_json_output: failingOutput }),
          createCandidate(),
        ],
      });

      assertVerificationExport(result);
    });

    it("should return no_similar_match_found when no candidates compile", async () => {
      const result = await verifySimilarity({
        chainId: chainFixture.chainId,
        address: chainFixture.defaultContractAddress,
        runtimeBytecode: chainFixture.defaultContractArtifact.deployedBytecode,
        creationData: {
          creationTransactionHash: chainFixture.defaultContractCreatorTx,
          creationBytecode: chainFixture.defaultContractArtifact.bytecode,
          deployer: getAddress(chainFixture.localSigner.address),
          blockNumber: chainFixture.defaultContractBlockNumber,
          txIndex: chainFixture.defaultContractTxIndex,
        },
        candidates: [{} as SimilarityCandidate],
      });

      assertErrorResponse(result, "no_similar_match_found");
    });

    describe("with a Solar candidate", function () {
      // The similarity route never compiles, so a stored Solar contract is a candidate like any other
      const SOLAR_FQN = "contracts/Factory.sol:Factory";
      let solarCase: any;
      let solarCompilation: SolarCompilation;

      before(async () => {
        solarCase = (
          await import("../integration/verification-cases/testdata/solar/full_match.json")
        ).default;
        solarCompilation = new SolarCompilation(
          new SolarLocal(config.get("solarRepo")),
          solarCase.input.compilerVersion,
          structuredClone(solarCase.input.stdJsonInput) as SolarJsonInput,
          { path: "contracts/Factory.sol", name: "Factory" },
        );
        await solarCompilation.compile();
        await solarCompilation.generateCborAuxdataPositions();
      });

      it("should verify using a stored Solar candidate", async () => {
        const result = await verifySimilarity({
          chainId: chainFixture.chainId,
          address: chainFixture.defaultContractAddress,
          runtimeBytecode: solarCase.onchain.deployedBytecode,
          creationData: {
            creationTransactionHash: chainFixture.defaultContractCreatorTx,
            creationBytecode: solarCase.onchain.creationBytecode,
            deployer: getAddress(chainFixture.localSigner.address),
            blockNumber: chainFixture.defaultContractBlockNumber,
            txIndex: chainFixture.defaultContractTxIndex,
          },
          candidates: [
            {
              std_json_input: structuredClone(solarCompilation.jsonInput),
              std_json_output: structuredClone(
                solarCompilation.compilerOutput!,
              ),
              version: solarCompilation.compilerVersion,
              fully_qualified_name: SOLAR_FQN,
              creation_cbor_auxdata:
                solarCompilation.creationBytecodeCborAuxdata,
              runtime_cbor_auxdata: solarCompilation.runtimeBytecodeCborAuxdata,
              metadata: solarCompilation.metadata!,
            },
          ],
        });

        expect(result).to.not.have.property("errorResponse");
        expect(result.verificationExport).to.deep.include({
          status: { runtimeMatch: "perfect", creationMatch: "perfect" },
        });
        expect(result.verificationExport!.compilation.compilerVersion).to.equal(
          solarCase.input.compilerVersion,
        );
        expect(
          result.verificationExport!.transformations.runtime.values.immutables,
        ).to.deep.equal(solarCase.verification.runtimeValues.immutables);
      });
    });
  });
});
