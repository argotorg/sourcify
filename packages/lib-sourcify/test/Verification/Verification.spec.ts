import { describe, it, before, after } from 'mocha';
import { expect, use } from 'chai';
import { Verification } from '../../src/Verification/Verification';
import type { ChildProcess } from 'child_process';
import {
  AbiCoder,
  Contract,
  getCreateAddress,
  Interface,
  type JsonRpcSigner,
  type Log,
  type LogDescription,
} from 'ethers';
import path from 'path';
import {
  assertCborTransformations,
  compileContractWithMetadata,
  createVyperCompilation,
  deployCompiledContract,
  deployFromAbiAndBytecode,
  expectVerification,
  getCompilationFromMetadata,
  solc,
  TestSolidityCompiler,
  vyperCompiler,
} from '../utils';
import {
  startHardhatNetwork,
  stopHardhatNetwork,
} from '@ethereum-sourcify/test-helpers';
import fs from 'fs';
import { VyperCompilation } from '../../src/Compilation/VyperCompilation';
import chaiAsPromised from 'chai-as-promised';
import { findSolcPlatform } from '@ethereum-sourcify/compilers';
import { SolidityCompilation, SourcifyChain } from '../../src';
import { SolidityBugType } from '../../src/Verification/VerificationTypes';
import Sinon from 'sinon';
import { YulCompilation } from '../../src/Compilation/YulCompilation';
import type { SolidityJsonInput } from '@ethereum-sourcify/compilers-types';

use(chaiAsPromised);

const STORAGE_CONTRACT_FOLDER = path.join(
  __dirname,
  '..',
  'sources',
  'Storage',
);
const APPEND_CBOR_SUPPORTED_VERSION = '0.8.28+commit.7893614a';

const HARDHAT_PORT = 8544;

const UNUSED_ADDRESS = '0x1F98431c8aD98523631AE4a59f267346ea31F984';

const hardhatChain = {
  name: 'Hardhat Network Localhost',
  shortName: 'Hardhat Network',
  chainId: 31337,
  faucets: [],
  infoURL: 'localhost',
  nativeCurrency: { name: 'localETH', symbol: 'localETH', decimals: 18 },
  network: 'testnet',
  networkId: 31337,
  rpcs: [
    {
      rpc: `http://localhost:${HARDHAT_PORT}`,
    },
  ],
  supported: true,
};

const sourcifyChainHardhat: SourcifyChain = new SourcifyChain(hardhatChain);

describe('Verification Class Tests', () => {
  let hardhatNodeProcess: ChildProcess;
  let signer: JsonRpcSigner;
  let sandbox: sinon.SinonSandbox;

  before(async () => {
    hardhatNodeProcess = await startHardhatNetwork(HARDHAT_PORT);
    signer = await sourcifyChainHardhat.rpcs[0].provider!.getSigner();
  });

  beforeEach(() => {
    sandbox = Sinon.createSandbox();
  });

  afterEach(() => {
    sandbox.restore();
  });

  after(async () => {
    await stopHardhatNetwork(hardhatNodeProcess);
  });

  describe('Basic Contract Verification', () => {
    it('should verify a simple contract', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Storage',
      );
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const compilation = await getCompilationFromMetadata(contractFolderPath);
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'perfect',
          creationMatch: null,
        },
      });
    });

    it('should verify a simple Yul contract', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Yul',
        'cas-forwarder',
      );
      const { contractAddress, txHash } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const jsonInput: SolidityJsonInput = JSON.parse(
        fs.readFileSync(
          path.join(contractFolderPath, 'jsonInput.json'),
          'utf8',
        ),
      );

      const yulCompilation = new YulCompilation(
        solc,
        '0.8.26+commit.8a97fa7a',
        jsonInput,
        { name: 'cas-forwarder', path: 'cas-forwarder.yul' },
      );

      const verification = new Verification(
        yulCompilation,
        sourcifyChainHardhat,
        contractAddress,
        txHash,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'partial',
          creationMatch: 'partial',
        },
      });
    });

    it('should verify contracts without solidity metadata', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        '0.4.x',
        '0.4.6',
      );
      const { contractAddress, txHash } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const contractPath = path.join(__dirname, '..', 'sources', '0.4.x');
      const sources = {
        'Simple.sol': {
          content: fs.readFileSync(
            path.join(contractPath, 'Simple.sol'),
            'utf8',
          ),
        },
      };

      const solcJsonInput: SolidityJsonInput = {
        language: 'Solidity',
        sources,
        settings: {
          outputSelection: {
            '*': {
              '*': ['*'],
            },
          },
        },
      };

      const compilation = new SolidityCompilation(
        new TestSolidityCompiler(),
        '0.4.6+commit.2dabbdf0',
        solcJsonInput,
        {
          name: 'Simple',
          path: 'Simple.sol',
        },
      );

      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
        txHash,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'partial',
          creationMatch: 'partial',
        },
      });

      expect(verification.compilation.metadata).to.be.undefined;
    });

    it('should partially verify a simple contract', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Storage',
      );
      const modifiedContractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'StorageModified',
      );
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const compilation = await getCompilationFromMetadata(
        modifiedContractFolderPath,
      );
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'partial',
          creationMatch: null,
        },
      });
    });

    it('should fail to verify a non-existing address', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Storage',
      );
      const compilation = await getCompilationFromMetadata(contractFolderPath);
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        UNUSED_ADDRESS,
      );

      await expect(verification.verify())
        .to.eventually.be.rejectedWith()
        .and.have.property('code', 'contract_not_deployed');
    });

    it('should verify a contract with multiple auxdata with wrong auxdata leading to a partial match', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'WithMultipleAuxdatas',
      );
      const { contractAddress, txHash } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
        [],
      );

      const compilation = await getCompilationFromMetadata(contractFolderPath);
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
        txHash,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'partial',
          creationMatch: 'partial',
        },
        transformations: {
          creation: {
            list: [
              {
                type: 'replace',
                reason: 'cborAuxdata',
                offset: 4148,
                id: '1',
              },
              {
                type: 'replace',
                reason: 'cborAuxdata',
                offset: 2775,
                id: '2',
              },
              {
                type: 'replace',
                reason: 'cborAuxdata',
                offset: 4095,
                id: '3',
              },
            ],
            values: {
              cborAuxdata: {
                '1': '0xa2646970667358221220fe338e4778c1623b5865cd4121849802c8ed68e688def4d95b606f2f02ec563e64736f6c63430008090033',
                '2': '0xa2646970667358221220bc654cadfb13b9ef229b6a2db4424f95dc4c52e3ae9b60648aa276f8eb0b3f8464736f6c63430008090033',
                '3': '0xa2646970667358221220eb4312065a8c0fb940ef11ef5853554a447a5325095ee0f8fbbbbfc43dbb1b7464736f6c63430008090033',
              },
            },
          },
        },
      });
    });

    it('should verify a library with call protection and add the transformation', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'CallProtectionForLibraries',
      );
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const compilation = await getCompilationFromMetadata(contractFolderPath);
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'perfect',
          creationMatch: null,
        },
        transformations: {
          runtime: {
            list: [
              {
                type: 'replace',
                reason: 'callProtection',
                offset: 1,
              },
            ],
            values: {
              callProtection: contractAddress.toLowerCase(),
            },
          },
        },
      });
    });

    it('should fully verify a library with call protection when viaIR is enabled', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'CallProtectionForLibrariesViaIR',
      );
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const compilation = await getCompilationFromMetadata(contractFolderPath);
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
      );
      await verification.verify();
      expectVerification(verification, {
        status: {
          runtimeMatch: 'perfect',
          creationMatch: null,
        },
      });
    });

    it('should return partial match when there is perfect bytecode match but no auxdata', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'NoAuxdata',
      );
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const compilation = await getCompilationFromMetadata(contractFolderPath);

      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'partial',
          creationMatch: null,
        },
      });
    });

    it('should throw an error when generateCborAuxdataPositions failed for a contract with cborAuxdata', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Storage',
      );
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const compilation = await getCompilationFromMetadata(contractFolderPath);

      sandbox
        .stub(compilation, 'generateCborAuxdataPositions')
        .throws(new Error('Cbor auxdata positions could not be generated'));

      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
      );

      await expect(verification.verify()).to.eventually.be.rejectedWith(
        "The deployed and recompiled bytecode don't match.",
      );
    });

    it('should throw an error when bytecodes dont match and no auxdata to ignore for a partial match', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'NoAuxdata',
      );
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const compilation = await getCompilationFromMetadata(contractFolderPath);

      Object.defineProperty(compilation, 'runtimeBytecode', {
        get: () =>
          '0x6080604052348015600f57600080fd5b506004361060325760003560e01c80633fa4f24514603757806355241077146051575b600080fd5b603d6069565b604051604891906090565b60405180910390f35b606760048036038101906063919060d5565b606f565b005b60005481565b8060008190555050565b6000819050919050565b608a816079565b82525050565b600060208201905060a360008301846083565b92915050565b600080fd5b60b5816079565b811460bf57600080fd5b50565b60008135905060cf8160ae565b92915050565b60006020828403121560e85760e760a9565b5b600060f48482850160c2565b9150509291505055',
      });

      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
      );

      await expect(verification.verify())
        .to.eventually.be.rejectedWith()
        .and.have.property('code', 'no_match');
    });

    it('should add constructor transformation with correct offset and arguments', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'WithImmutables',
      );
      const { contractAddress, txHash } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
        ['12345'],
      );

      const compilation = await getCompilationFromMetadata(contractFolderPath);
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
        txHash,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'perfect',
          creationMatch: 'perfect',
        },
        transformations: {
          creation: {
            list: [
              {
                type: 'insert',
                reason: 'constructorArguments',
                offset: 970,
              },
            ],
            values: {
              constructorArguments:
                '0x0000000000000000000000000000000000000000000000000000000000003039',
            },
          },
        },
      });
    });

    it('should detect extra file input bug when optimizer is enabled', async () => {
      // Deploy the original contract
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'ExtraFilesBytecodeMismatch',
      );
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      // Try to verify with a compilation that has extra files
      const compilation = await getCompilationFromMetadata(contractFolderPath);

      const failingVerification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
      );

      await expect(failingVerification.verify())
        .to.eventually.be.rejectedWith()
        .and.have.property('code', 'extra_file_input_bug');

      // Read all files from the sources directory
      const sourcesPath = path.join(contractFolderPath, 'complete_sources');
      const sourceFiles: string[] = [];
      const readDirRecursively = (dir: string) => {
        const files = fs.readdirSync(dir);
        for (const file of files) {
          const fullPath = path.join(dir, file);
          if (fs.statSync(fullPath).isDirectory()) {
            readDirRecursively(fullPath);
          } else {
            sourceFiles.push(fullPath);
          }
        }
      };
      readDirRecursively(sourcesPath);

      const additionalSources: Record<string, { content: string }> = {};
      for (const fullPath of sourceFiles) {
        const content = fs.readFileSync(fullPath, 'utf8');
        const relativePath = path.relative(sourcesPath, fullPath);
        additionalSources[relativePath] = { content };
      }

      // Use the full sources as the input
      compilation.jsonInput.sources = additionalSources;

      // Try to verify again with the full sources
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'perfect',
          creationMatch: null,
        },
      });

      // All sources must be kept because they affect the bytecode
      // due to the extra file input bug
      expect(Object.keys(verification.compilation.sources)).to.have.members(
        Object.keys(additionalSources),
      );
    });

    it('should remove sources unused by the compilation target', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Storage',
      );
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const compilation = await getCompilationFromMetadata(contractFolderPath);
      const neededSourcePaths = Object.keys(compilation.jsonInput.sources);

      // Add a source that is unrelated to the compilation target
      compilation.jsonInput.sources['contracts/Unrelated.sol'] = {
        content:
          '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.4;\ncontract Unrelated { uint256 number; }\n',
      };

      const compileSpy = sandbox.spy(compilation.compiler, 'compile');

      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'perfect',
          creationMatch: null,
        },
      });

      // Only the sources listed in the metadata should be kept
      expect(Object.keys(verification.compilation.sources)).to.have.members(
        neededSourcePaths,
      );
      expect(
        Object.keys(verification.export().compilation.sources),
      ).to.have.members(neededSourcePaths);
      // With the optimizer disabled there must be no check compilation
      expect(compileSpy.callCount).to.equal(1);
    });

    it('should remove unused sources with the optimizer enabled after a check compilation', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'CallProtectionForLibraries',
      );
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const compilation = await getCompilationFromMetadata(contractFolderPath);
      const neededSourcePaths = Object.keys(compilation.jsonInput.sources);

      // Add a source that is unrelated to the compilation target
      compilation.jsonInput.sources['contracts/Unrelated.sol'] = {
        content:
          '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract Unrelated { uint256 number; }\n',
      };

      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
      );
      await verification.verify();

      expect(verification.status.runtimeMatch).to.equal('perfect');
      expect(Object.keys(verification.compilation.sources)).to.have.members(
        neededSourcePaths,
      );
    });

    it('should remove unused sources for solc >=0.8.22 without a check compilation', async () => {
      // CBORInTheMiddle is compiled with 0.8.26 and the optimizer enabled but
      // solc's default Yul optimizer steps, so the extra file input bug cannot
      // occur and the check compilation must be skipped
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'CBORInTheMiddle',
      );
      const unrelatedSourcePath = 'contracts/Unrelated.sol';
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const compilation = await getCompilationFromMetadata(contractFolderPath);
      const neededSourcePaths = Object.keys(compilation.jsonInput.sources);

      // Add a source that is unrelated to the compilation target
      compilation.jsonInput.sources[unrelatedSourcePath] = {
        content:
          '// SPDX-License-Identifier: MIT\npragma solidity ^0.8.0;\ncontract Unrelated { uint256 number; }\n',
      };

      // The check compilation is the only one that drops the unrelated source.
      // Its sources must be recorded as the call happens because the input is
      // mutated afterwards, and this contract also recompiles to locate its
      // CBOR auxdata, so counting the calls is not enough.
      const compiledSourcePaths: string[][] = [];
      const originalCompile = compilation.compiler.compile.bind(
        compilation.compiler,
      );
      sandbox
        .stub(compilation.compiler, 'compile')
        .callsFake(async (version, jsonInput, forceEmscripten) => {
          compiledSourcePaths.push(Object.keys(jsonInput.sources));
          return originalCompile(version, jsonInput, forceEmscripten);
        });

      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
      );
      await verification.verify();

      expect(verification.status.runtimeMatch).to.equal('perfect');
      expect(Object.keys(verification.compilation.sources)).to.have.members(
        neededSourcePaths,
      );
      expect(
        compiledSourcePaths.every((paths) =>
          paths.includes(unrelatedSourcePath),
        ),
      ).to.be.true;
    });

    it('should NOT diagnose extra_file_input_bug when bytecodes have no CBOR metadata (pre-0.4.7)', async () => {
      // Pre-0.4.7 contracts have no CBOR metadata. splitAuxdata returns a single-element array
      // for such bytecodes, so the auxdata at index [1] is undefined.
      // undefined === undefined must NOT trigger the extra_file_input_bug diagnosis.
      // See: https://github.com/argotorg/sourcify/issues/2729
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Storage',
      );
      const compilation = await getCompilationFromMetadata(contractFolderPath);

      // Enable optimizer to match the condition that previously caused the misdiagnosis
      (compilation.jsonInput.settings as any).optimizer = {
        enabled: true,
        runs: 200,
      };

      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        '0x0000000000000000000000000000000000000001', // dummy address, not deployed
      );

      // Stub onchainRuntimeBytecode and compilation.runtimeBytecode with bytecodes
      // that have no CBOR metadata (short synthetic bytecodes that differ from each other)
      Sinon.stub(verification, 'onchainRuntimeBytecode' as any).get(
        () => '0x6060604052',
      );
      Sinon.stub(verification.compilation, 'runtimeBytecode' as any).get(
        () => '0x6060604060',
      );

      const result = verification.handleSolidityExtraFileInputBug();
      expect(result).to.equal(SolidityBugType.NONE);

      Sinon.restore();
    });

    it('should fail when bytecode could not be fetched', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Storage',
      );
      // Create a chain with invalid RPC to simulate unavailability
      const unavailableChain = new SourcifyChain({
        ...hardhatChain,
        rpcs: [
          {
            rpc: 'http://localhost:1234',
            urlWithoutApiKey: 'http://localhost:1234',
            maskedUrl: 'http://localhost:1234',
          },
        ],
      });

      const compilation = await getCompilationFromMetadata(contractFolderPath);
      const verification = new Verification(
        compilation,
        unavailableChain,
        UNUSED_ADDRESS,
      );

      await expect(verification.verify())
        .to.eventually.be.rejectedWith()
        .and.have.property('code', 'cannot_fetch_bytecode');
    });

    // This test was introduced to test if lib-sourcify can handle multiple equal auxdatas in the creation bytecode
    // The function `findAuxdataPositions` used to fail to assign the proper offset values resulting in a null creation match
    // Read more here: https://github.com/argotorg/sourcify/issues/1980
    // Fixed by PR: https://github.com/argotorg/sourcify/pull/2159
    it('should verify a contract with multiple equal auxdatas', async () => {
      // The files in this directory were modified to cause a partial match (see ./sources/src/PetersMain.sol:1)
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'MultipleEqualAuxdatas',
      );
      const { contractAddress, txHash } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const compilation = await getCompilationFromMetadata(contractFolderPath);
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
        txHash,
      );
      await verification.verify();

      expectVerification(verification, {
        cborAuxdata: {
          creation: {
            '1': {
              offset: 10314,
              value:
                '0xa26469706673582212204417a8927dce438741a0ee03a8a39592a8149d0264b9829ce2a1367eda64155764736f6c63430008110033',
            },
            '2': {
              offset: 21088,
              value:
                '0xa264697066735822122022e52c61b11b7c9141086dac1d81a484ae42bdd45269df5eff2bc04709dbd2ce64736f6c63430008110033',
            },
            '3': {
              offset: 28342,
              value:
                '0xa2646970667358221220900c911a52dbfc724dd2c3f1f6325974708ada8ac1048f422e27bd2eff3312b564736f6c63430008110033',
            },
            '4': {
              offset: 34802,
              value:
                '0xa264697066735822122046cef13e939973f461d6d5184a2f95f92518d099f366ea7e22f7777f92a0c25164736f6c63430008110033',
            },
            '5': {
              offset: 41262,
              value:
                '0xa264697066735822122046cef13e939973f461d6d5184a2f95f92518d099f366ea7e22f7777f92a0c25164736f6c63430008110033',
            },
            '6': {
              offset: 48516,
              value:
                '0xa2646970667358221220900c911a52dbfc724dd2c3f1f6325974708ada8ac1048f422e27bd2eff3312b564736f6c63430008110033',
            },
          },
        },
        status: {
          runtimeMatch: 'partial',
          creationMatch: 'partial',
        },
        transformations: {
          creation: {
            list: [
              {
                type: 'replace',
                reason: 'cborAuxdata',
                offset: 10314,
                id: '1',
              },
              {
                type: 'replace',
                reason: 'cborAuxdata',
                offset: 21088,
                id: '2',
              },
              {
                type: 'replace',
                reason: 'cborAuxdata',
                offset: 28342,
                id: '3',
              },
              {
                type: 'replace',
                reason: 'cborAuxdata',
                offset: 34802,
                id: '4',
              },
              {
                type: 'replace',
                reason: 'cborAuxdata',
                offset: 41262,
                id: '5',
              },
              {
                type: 'replace',
                reason: 'cborAuxdata',
                offset: 48516,
                id: '6',
              },
            ],
            values: {
              cborAuxdata: {
                '1': '0xa2646970667358221220490ef44aec87e88a7eb0c397b57d8dc1e9bf0bb0cfd90606f1e5895ec6b7985664736f6c63430008110033',
                '2': '0xa264697066735822122022e52c61b11b7c9141086dac1d81a484ae42bdd45269df5eff2bc04709dbd2ce64736f6c63430008110033',
                '3': '0xa2646970667358221220900c911a52dbfc724dd2c3f1f6325974708ada8ac1048f422e27bd2eff3312b564736f6c63430008110033',
                '4': '0xa264697066735822122046cef13e939973f461d6d5184a2f95f92518d099f366ea7e22f7777f92a0c25164736f6c63430008110033',
                '5': '0xa264697066735822122046cef13e939973f461d6d5184a2f95f92518d099f366ea7e22f7777f92a0c25164736f6c63430008110033',
                '6': '0xa2646970667358221220900c911a52dbfc724dd2c3f1f6325974708ada8ac1048f422e27bd2eff3312b564736f6c63430008110033',
              },
            },
          },
        },
      });
    });

    describe('Support contracts deployed with missing metadata hash (#2374)', () => {
      it('should partially match when deployed bytecodeHash none is verified with standard metadata', async () => {
        const deploymentCompilation = await compileContractWithMetadata(
          STORAGE_CONTRACT_FOLDER,
          (metadata) => {
            metadata.compiler.version = APPEND_CBOR_SUPPORTED_VERSION;
            metadata.settings.metadata = {
              ...(metadata.settings.metadata ?? {}),
              bytecodeHash: 'none',
            };
            delete metadata.settings.metadata.appendCBOR;
          },
        );
        const { contractAddress } = await deployCompiledContract(
          signer,
          deploymentCompilation,
        );

        const verificationCompilation = await compileContractWithMetadata(
          STORAGE_CONTRACT_FOLDER,
          (metadata) => {
            metadata.compiler.version = APPEND_CBOR_SUPPORTED_VERSION;
          },
        );

        const verification = new Verification(
          verificationCompilation,
          sourcifyChainHardhat,
          contractAddress,
        );
        await verification.verify();

        expectVerification(verification, {
          status: {
            runtimeMatch: 'partial',
            creationMatch: null,
          },
        });
        assertCborTransformations(verification.transformations.runtime?.list);
        expect(verification.transformations.runtime?.list[0]).to.deep.equal({
          type: 'replace',
          reason: 'cborAuxdata',
          offset: 283,
          length: 53,
          id: '1',
        });
        expect(
          verification.transformations.runtime?.values?.cborAuxdata,
        ).to.deep.equal({
          '1': '0xa164736f6c634300081c000a',
        });
      });

      it('should partially match when deployed appendCBOR false is verified with standard metadata', async () => {
        const deploymentCompilation = await compileContractWithMetadata(
          STORAGE_CONTRACT_FOLDER,
          (metadata) => {
            metadata.compiler.version = APPEND_CBOR_SUPPORTED_VERSION;
            metadata.settings.metadata = {
              ...(metadata.settings.metadata ?? {}),
              appendCBOR: false,
            };
            delete metadata.settings.metadata.bytecodeHash;
          },
        );
        const { contractAddress } = await deployCompiledContract(
          signer,
          deploymentCompilation,
        );

        const verificationCompilation = await compileContractWithMetadata(
          STORAGE_CONTRACT_FOLDER,
          (metadata) => {
            metadata.compiler.version = APPEND_CBOR_SUPPORTED_VERSION;
          },
        );

        const verification = new Verification(
          verificationCompilation,
          sourcifyChainHardhat,
          contractAddress,
        );
        await verification.verify();

        expectVerification(verification, {
          status: {
            runtimeMatch: 'partial',
            creationMatch: null,
          },
        });
        assertCborTransformations(verification.transformations.runtime?.list);
        expect(verification.transformations.runtime?.list[0]).to.deep.equal({
          type: 'delete',
          reason: 'cborAuxdata',
          offset: 282, // This offset takes into account also the fe byte added before the auxdata
          length: 54,
        });
        expect(
          verification.compilation.runtimeBytecodeCborAuxdata,
        ).to.deep.equal({
          '1': {
            offset: 283, // This offset should be the real offset of the auxdata (without the fe byte)
            value:
              '0xa2646970667358221220a3e6e8f064de1f9ce708206d52c7a1f6ba8e0f14812bdce51a2d856d2a5a003564736f6c634300081c0033',
          },
        });
        expect(
          verification.transformations.runtime?.values?.cborAuxdata,
        ).to.deep.equal({});
      });

      it('should partially match when deployed appendCBOR false is verified with metadata bytecodeHash none', async () => {
        const deploymentCompilation = await compileContractWithMetadata(
          STORAGE_CONTRACT_FOLDER,
          (metadata) => {
            metadata.compiler.version = APPEND_CBOR_SUPPORTED_VERSION;
            metadata.settings.metadata = {
              ...(metadata.settings.metadata ?? {}),
              appendCBOR: false,
            };
            delete metadata.settings.metadata.bytecodeHash;
          },
        );
        const { contractAddress } = await deployCompiledContract(
          signer,
          deploymentCompilation,
        );

        const verificationCompilation = await getCompilationFromMetadata(
          STORAGE_CONTRACT_FOLDER,
          (metadata) => {
            metadata.compiler.version = APPEND_CBOR_SUPPORTED_VERSION;
            metadata.settings.metadata = {
              ...(metadata.settings.metadata ?? {}),
              bytecodeHash: 'none',
            };
            delete metadata.settings.metadata.appendCBOR;
          },
        );

        const verification = new Verification(
          verificationCompilation,
          sourcifyChainHardhat,
          contractAddress,
        );
        await verification.verify();

        expectVerification(verification, {
          status: {
            runtimeMatch: 'partial',
            creationMatch: null,
          },
        });
        assertCborTransformations(verification.transformations.runtime?.list);
        expect(verification.transformations.runtime?.list[0]).to.deep.equal({
          type: 'delete',
          reason: 'cborAuxdata',
          offset: 282, // This offset takes into account also the fe byte added before the auxdata
          length: 13,
        });
        expect(
          verification.compilation.runtimeBytecodeCborAuxdata,
        ).to.deep.equal({
          '1': {
            offset: 283, // This offset should be the real offset of the auxdata (without the fe byte)
            value: '0xa164736f6c634300081c000a',
          },
        });
        expect(
          verification.transformations.runtime?.values?.cborAuxdata,
        ).to.deep.equal({});
      });
    });
  });

  describe('Library Contract Verification', () => {
    it('should verify a contract with library placeholders', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'UsingLibrary',
      );
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const compilation = await getCompilationFromMetadata(contractFolderPath);
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'perfect',
          creationMatch: null,
        },
        libraryMap: {
          runtime: {
            __$da572ae5e60c838574a0f88b27a0543803$__:
              '11fea6722e00ba9f43861a6e4da05fecdf9806b7',
          },
        },
      });
    });
  });

  describe('Misleading match guards', () => {
    // Deploys raw runtime bytecode with a minimal CODECOPY/RETURN prologue
    async function deployRuntimeBytecode(runtime: string): Promise<string> {
      const code = runtime.replace(/^0x/, '');
      const length = (code.length / 2).toString(16).padStart(4, '0');
      const creation = `0x61${length}80600c6000396000f3${code}`;
      const tx = await signer.sendTransaction({ data: creation });
      const receipt = await tx.wait();
      if (!receipt?.contractAddress) {
        throw new Error('Deployment did not return a contract address');
      }
      return receipt.contractAddress;
    }

    it('does not treat a leading PUSH20 in Yul as library call protection', async () => {
      const content = `object "PushTwenty" {
  code {
    datacopy(0, dataoffset("runtime"), datasize("runtime"))
    return(0, datasize("runtime"))
  }
  object "runtime" {
    code {
      // PUSH20 0x00..00 BALANCE POP: the operand is executable data, not a guard
      verbatim_0i_0o(hex"73${'00'.repeat(20)}3150")
      stop()
    }
  }
}
`;
      const jsonInput = {
        language: 'Yul',
        sources: { 'PushTwenty.yul': { content } },
        settings: {
          optimizer: { enabled: false },
          outputSelection: { '*': { '*': ['*'] } },
        },
      } as unknown as SolidityJsonInput;
      const makeCompilation = () =>
        new YulCompilation(solc, '0.8.26+commit.8a97fa7a', jsonInput, {
          name: 'PushTwenty',
          path: 'PushTwenty.yul',
        });

      const compiled = makeCompilation();
      await compiled.compile();
      const zeroOperandRuntime = compiled.runtimeBytecode;
      expect(zeroOperandRuntime.startsWith('0x73' + '00'.repeat(20))).to.be
        .true;

      // Control: deployed exactly as compiled, Yul still verifies
      const honestAddress = await deployRuntimeBytecode(zeroOperandRuntime);
      const honest = new Verification(
        makeCompilation(),
        sourcifyChainHardhat,
        honestAddress,
      );
      await honest.verify();
      expectVerification(honest, {
        status: { runtimeMatch: 'partial', creationMatch: null },
      });
      expect(honest.transformations.runtime.list).to.be.empty;

      // Deployed with a different operand: the source would call another address
      const tamperedRuntime =
        '0x73' +
        UNUSED_ADDRESS.slice(2).toLowerCase() +
        zeroOperandRuntime.slice(44);
      const tamperedAddress = await deployRuntimeBytecode(tamperedRuntime);
      const tampered = new Verification(
        makeCompilation(),
        sourcifyChainHardhat,
        tamperedAddress,
      );
      await expect(tampered.verify())
        .to.eventually.be.rejectedWith()
        .and.have.property('code', 'no_match');
    });

    it('does not apply the call protection transformation when the onchain code does not start with PUSH20 and the contract address', async () => {
      const content = `// SPDX-License-Identifier: MIT
pragma solidity 0.8.19;

library MathLib {
    function increment(uint256 x) external pure returns (uint256) {
        return x + 1;
    }
}
`;
      // The optimizer is off. With the optimizer on, a mismatch gives the extra_file_input_bug error.
      const jsonInput = {
        language: 'Solidity',
        sources: { 'MathLib.sol': { content } },
        settings: {
          optimizer: { enabled: false, runs: 200 },
          outputSelection: { '*': { '*': ['*'] } },
        },
      } as unknown as SolidityJsonInput;
      const makeCompilation = () =>
        new SolidityCompilation(solc, '0.8.19+commit.7dd6d404', jsonInput, {
          name: 'MathLib',
          path: 'MathLib.sol',
        });

      const compiled = makeCompilation();
      await compiled.compile();
      const zeroOperandRuntime = compiled.runtimeBytecode;
      expect(zeroOperandRuntime.startsWith('0x73' + '00'.repeat(20) + '3014'))
        .to.be.true;

      // Control: deployed exactly as compiled, the library still verifies
      const unchangedAddress = await deployRuntimeBytecode(zeroOperandRuntime);
      const unchanged = new Verification(
        makeCompilation(),
        sourcifyChainHardhat,
        unchangedAddress,
      );
      await unchanged.verify();
      expectVerification(unchanged, {
        status: { runtimeMatch: 'perfect', creationMatch: null },
      });
      expect(unchanged.transformations.runtime.list).to.be.empty;

      // The first 21 bytes are not PUSH20 and an address
      const fillerAddress = await deployRuntimeBytecode(
        '0x' + '5b'.repeat(21) + zeroOperandRuntime.slice(44),
      );
      const filler = new Verification(
        makeCompilation(),
        sourcifyChainHardhat,
        fillerAddress,
      );
      await expect(filler.verify())
        .to.eventually.be.rejectedWith()
        .and.have.property('code', 'no_match');
      expect(filler.status.runtimeMatch).to.be.null;
      expect(filler.status.creationMatch).to.be.null;

      // The PUSH20 operand is another address
      const otherOperandAddress = await deployRuntimeBytecode(
        '0x73' +
          UNUSED_ADDRESS.slice(2).toLowerCase() +
          zeroOperandRuntime.slice(44),
      );
      const otherOperand = new Verification(
        makeCompilation(),
        sourcifyChainHardhat,
        otherOperandAddress,
      );
      await expect(otherOperand.verify())
        .to.eventually.be.rejectedWith()
        .and.have.property('code', 'no_match');
      expect(otherOperand.status.runtimeMatch).to.be.null;
      expect(otherOperand.status.creationMatch).to.be.null;
    });

    it('refuses a match when the call protection immutable of a viaIR library is not the contract address', async () => {
      const content = `// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

library Counter {
    function increment(uint256[] storage values) external {
        values.push(1);
    }
}
`;
      // The optimizer is off. With the optimizer on, a mismatch gives the extra_file_input_bug error.
      const jsonInput = {
        language: 'Solidity',
        sources: { 'Counter.sol': { content } },
        settings: {
          viaIR: true,
          optimizer: { enabled: false, runs: 200 },
          outputSelection: { '*': { '*': ['*'] } },
        },
      } as unknown as SolidityJsonInput;
      const makeCompilation = () =>
        new SolidityCompilation(solc, '0.8.26+commit.8a97fa7a', jsonInput, {
          name: 'Counter',
          path: 'Counter.sol',
        });

      const compiled = makeCompilation();
      await compiled.compile();
      const references = compiled.immutableReferences.library_deploy_address;
      expect(references).to.have.length.greaterThan(0);

      // Patch the immutable by hand, like a deployer with raw bytecode could
      const setDeployAddress = (address: string) => {
        let bytecode = compiled.runtimeBytecode;
        references.forEach((ref) => {
          const start = ref.start * 2 + 2;
          bytecode =
            bytecode.slice(0, start) +
            address
              .slice(2)
              .toLowerCase()
              .padStart(ref.length * 2, '0') +
            bytecode.slice(start + ref.length * 2);
        });
        return bytecode;
      };

      // Control: the immutable is the contract address
      const expectedAddress = getCreateAddress({
        from: await signer.getAddress(),
        nonce: await signer.getNonce(),
      });
      const honestAddress = await deployRuntimeBytecode(
        setDeployAddress(expectedAddress),
      );
      expect(honestAddress).to.equal(expectedAddress);
      const honest = new Verification(
        makeCompilation(),
        sourcifyChainHardhat,
        honestAddress,
      );
      await honest.verify();
      expectVerification(honest, {
        status: { runtimeMatch: 'perfect', creationMatch: null },
      });

      // The immutable is another address
      const otherAddress = await deployRuntimeBytecode(
        setDeployAddress(UNUSED_ADDRESS),
      );
      const other = new Verification(
        makeCompilation(),
        sourcifyChainHardhat,
        otherAddress,
      );
      await expect(other.verify())
        .to.eventually.be.rejectedWith()
        .and.have.property('code', 'no_match');
      expect(other.status.runtimeMatch).to.be.null;
      expect(other.status.creationMatch).to.be.null;
    });

    it('refuses a match when one library is linked to different addresses', async () => {
      const content = `// SPDX-License-Identifier: MIT
pragma solidity 0.8.19;

library MathLib {
    function increment(uint256 x) external pure returns (uint256) {
        return x + 1;
    }
}

contract LinkedTwice {
    function first(uint256 x) external pure returns (uint256) {
        return MathLib.increment(x);
    }

    function second(uint256 x) external pure returns (uint256) {
        return MathLib.increment(x) + 1;
    }
}
`;
      const jsonInput = {
        language: 'Solidity',
        sources: { 'LinkedTwice.sol': { content } },
        settings: {
          optimizer: { enabled: false, runs: 200 },
          outputSelection: { '*': { '*': ['*'] } },
        },
      } as unknown as SolidityJsonInput;
      const makeCompilation = () =>
        new SolidityCompilation(solc, '0.8.19+commit.7dd6d404', jsonInput, {
          name: 'LinkedTwice',
          path: 'LinkedTwice.sol',
        });

      const compiled = makeCompilation();
      await compiled.compile();
      const linkRefs =
        compiled.runtimeLinkReferences['LinkedTwice.sol'].MathLib;
      expect(linkRefs).to.have.lengthOf(2);

      // Patch the placeholders by hand, like a deployer with raw bytecode could
      const link = (addresses: string[]) => {
        let bytecode = compiled.runtimeBytecode;
        linkRefs.forEach((ref, i) => {
          const start = ref.start * 2 + 2;
          bytecode =
            bytecode.slice(0, start) +
            addresses[i].slice(2).toLowerCase() +
            bytecode.slice(start + ref.length * 2);
        });
        return bytecode;
      };
      const libraryA = '0x1111111111111111111111111111111111111111';
      const libraryB = '0x2222222222222222222222222222222222222222';

      // Control: both call sites use the same library
      const consistentAddress = await deployRuntimeBytecode(
        link([libraryA, libraryA]),
      );
      const consistent = new Verification(
        makeCompilation(),
        sourcifyChainHardhat,
        consistentAddress,
      );
      await consistent.verify();
      expectVerification(consistent, {
        status: { runtimeMatch: 'perfect', creationMatch: null },
      });
      expect(consistent.transformations.runtime.values.libraries).to.deep.equal(
        { 'LinkedTwice.sol:MathLib': libraryA },
      );

      // The first call site goes to another contract than the second one
      const inconsistentAddress = await deployRuntimeBytecode(
        link([libraryB, libraryA]),
      );
      const inconsistent = new Verification(
        makeCompilation(),
        sourcifyChainHardhat,
        inconsistentAddress,
      );
      await expect(inconsistent.verify())
        .to.eventually.be.rejectedWith()
        .and.have.property('code', 'no_match');
    });

    it('refuses a match when one immutable has different values', async () => {
      const content = `// SPDX-License-Identifier: MIT
pragma solidity 0.8.19;

contract Owned {
    address public immutable owner;

    constructor(address _owner) {
        owner = _owner;
    }

    function withdraw() external {
        require(msg.sender == owner, "not owner");
        payable(owner).transfer(address(this).balance);
    }
}
`;
      const jsonInput = {
        language: 'Solidity',
        sources: { 'Owned.sol': { content } },
        settings: {
          optimizer: { enabled: false, runs: 200 },
          outputSelection: { '*': { '*': ['*'] } },
        },
      } as unknown as SolidityJsonInput;
      const makeCompilation = () =>
        new SolidityCompilation(solc, '0.8.19+commit.7dd6d404', jsonInput, {
          name: 'Owned',
          path: 'Owned.sol',
        });

      const compiled = makeCompilation();
      await compiled.compile();
      const [astId, references] = Object.entries(
        compiled.immutableReferences,
      )[0];
      expect(references.length).to.be.greaterThan(1);

      // Patch the immutable by hand, like a deployer with raw bytecode could
      const setImmutable = (owners: string[]) => {
        let bytecode = compiled.runtimeBytecode;
        references.forEach((ref, i) => {
          const start = ref.start * 2 + 2;
          bytecode =
            bytecode.slice(0, start) +
            owners[Math.min(i, owners.length - 1)]
              .slice(2)
              .toLowerCase()
              .padStart(ref.length * 2, '0') +
            bytecode.slice(start + ref.length * 2);
        });
        return bytecode;
      };
      const ownerA = '0x1111111111111111111111111111111111111111';
      const ownerB = '0x2222222222222222222222222222222222222222';

      // Control: each reference has the same owner
      const consistentAddress = await deployRuntimeBytecode(
        setImmutable([ownerA]),
      );
      const consistent = new Verification(
        makeCompilation(),
        sourcifyChainHardhat,
        consistentAddress,
      );
      await consistent.verify();
      expectVerification(consistent, {
        status: { runtimeMatch: 'perfect', creationMatch: null },
      });
      expect(
        consistent.transformations.runtime.values.immutables,
      ).to.deep.equal({ [astId]: '0x' + ownerA.slice(2).padStart(64, '0') });

      // The first reference has another owner than the other references
      const inconsistentAddress = await deployRuntimeBytecode(
        setImmutable([ownerB, ownerA]),
      );
      const inconsistent = new Verification(
        makeCompilation(),
        sourcifyChainHardhat,
        inconsistentAddress,
      );
      await expect(inconsistent.verify())
        .to.eventually.be.rejectedWith()
        .and.have.property('code', 'no_match');
      expect(inconsistent.status.runtimeMatch).to.be.null;
    });
  });

  describe('Immutable Contract Verification', () => {
    it('should verify a contract with immutables', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'WithImmutables',
      );
      const { contractAddress, txHash } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
        ['12345'],
      );

      const compilation = await getCompilationFromMetadata(contractFolderPath);
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
        txHash,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'perfect',
          creationMatch: 'perfect',
        },
        transformations: {
          runtime: {
            list: [
              {
                type: 'replace',
                reason: 'immutable',
                offset: 608,
                id: '3',
              },
            ],
            values: {
              immutables: {
                '3': '0x0000000000000000000000000000000000000000000000000000000000003039',
              },
            },
          },
          creation: {
            list: [
              {
                type: 'insert',
                reason: 'constructorArguments',
                offset: 970,
              },
            ],
            values: {
              constructorArguments:
                '0x0000000000000000000000000000000000000000000000000000000000003039',
            },
          },
        },
      });
    });
  });

  describe('Verification Results', () => {
    it('should return correct verification status and bytecodes', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Storage',
      );

      // Deploy the contract
      const { contractAddress, txHash } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      // Get compilation using the helper
      const compilation = await getCompilationFromMetadata(contractFolderPath);

      // Create and verify using the Verification class directly
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
        txHash,
      );
      await verification.verify();

      // This test just checks that Verification's getter properties return values formatted correctly
      expectVerification(verification, {
        status: {
          runtimeMatch: 'perfect',
          creationMatch: 'perfect',
        },
      });

      // Test onchainRuntimeBytecode
      expect(verification.onchainRuntimeBytecode).to.be.a('string');

      // Test onchainCreationBytecode
      expect(verification.onchainCreationBytecode).to.be.a('string');

      // Test getTransformations
      expectVerification(verification, {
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
      });

      // Test getDeploymentInfo
      const deploymentInfo = verification.deploymentInfo;
      expectVerification(verification, {
        deploymentInfo: {
          blockNumber: deploymentInfo.blockNumber,
          txIndex: deploymentInfo.txIndex,
          deployer: deploymentInfo.deployer,
        },
      });

      // Test getLibraryMap
      expectVerification(verification, {
        libraryMap: {
          runtime: {},
          creation: {},
        },
      });
    });
  });

  describe('ViaIR Compilation', () => {
    it('should verify a contract with viaIR:true', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'StorageViaIR',
      );
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const compilation = await getCompilationFromMetadata(contractFolderPath);
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'perfect',
          creationMatch: null,
        },
      });
    });

    it('should verify a contract with viaIR:true, optimizer disabled, and compiler <0.8.21', async function () {
      const solcPlatform = findSolcPlatform();
      // can't really run this if we can't run a platform-native binary but only Emscripten (solc-js)
      if (!solcPlatform) {
        console.log(
          `skipping test as the running machine can't run a platform-native binary. The platform and architechture is ${process.platform} ${process.arch}`,
        );
        this.skip();
      }

      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'ViaIRUnoptimizedMismatch',
      );
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const compilation = await getCompilationFromMetadata(contractFolderPath);
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'perfect',
          creationMatch: null,
        },
      });
    });

    // https://github.com/argotorg/sourcify/issues/1159
    it('should verify a contract compiled with nightly solidity', async function () {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Nightly',
      );

      // The artifact has the bytecode from the Emscripten compiler.
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      // Get compilation using the helper
      const compilation = await getCompilationFromMetadata(contractFolderPath);

      // Create and verify using the Verification class directly
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'perfect',
          creationMatch: null,
        },
      });
    });

    it('should verify a contract by finding perfect metadata and recompile the contract with the new sources', async function () {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'ContractWithVariatedSources',
      );

      // The artifact has the bytecode from the Emscripten compiler.
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      // Get compilation using the helper
      const compilation = await getCompilationFromMetadata(contractFolderPath);

      // Create and verify using the Verification class directly
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'perfect',
          creationMatch: null,
        },
      });
    });
  });

  describe('Creation Transaction Verification', () => {
    it('should verify with creation transaction hash', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'WithImmutables',
      );
      const { contractAddress, txHash } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
        ['12345'],
      );

      const compilation = await getCompilationFromMetadata(contractFolderPath);
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
        txHash,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'perfect',
          creationMatch: 'perfect',
        },
      });
    });
  });

  describe('Vyper Compilation Tests', () => {
    it('should verify a simple Vyper contract', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Vyper',
        'testcontract',
      );
      const { contractAddress, txHash } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const vyperCompilation = await createVyperCompilation(
        contractFolderPath,
        '0.3.10+commit.91361694',
      );

      const verification = new Verification(
        vyperCompilation,
        sourcifyChainHardhat,
        contractAddress,
        txHash,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'partial',
          creationMatch: 'partial',
        },
      });
    });

    // See issue #2233 to learn more about this test case
    it('should handle Vyper contracts <0.3.10 with constructor properties', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Vyper',
        'constructorArguments_0_3_9',
      );
      const { contractAddress, txHash } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const vyperCompilation = await createVyperCompilation(
        contractFolderPath,
        '0.3.9+commit.66b96705',
        {
          evmVersion: 'cancun',
        },
      );

      const verification = new Verification(
        vyperCompilation,
        sourcifyChainHardhat,
        contractAddress,
        txHash,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'partial',
          creationMatch: 'partial',
        },
        cborAuxdata: {
          runtime: {
            '1': {
              offset: 1844,
              value: '0xa165767970657283000309000b',
            },
          },
          creation: {},
        },
      });
    });

    it('should verify a Vyper contract with immutables', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Vyper',
        'withImmutables',
      );
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
        [5], // Constructor argument for immutable value
      );

      const vyperCompilation = await createVyperCompilation(
        contractFolderPath,
        '0.4.0+commit.e9db8d9f',
        {
          evmVersion: 'london',
          optimize: 'codesize',
        },
      );

      const verification = new Verification(
        vyperCompilation,
        sourcifyChainHardhat,
        contractAddress,
      );
      await verification.verify();

      // Check if immutable values are correctly set
      expectVerification(verification, {
        status: {
          runtimeMatch: 'partial',
          creationMatch: null,
        },
        transformations: {
          runtime: {
            list: [
              {
                type: 'insert',
                reason: 'immutable',
                offset: 167,
                id: '0',
              },
            ],
            values: {
              immutables: {
                '0': '0x000000000000000000000000f39fd6e51aad88f6f4ce6ab8827279cfffb92266000000000000000000000000000000000000000000000000000000000000000500000000000000000000000000000000000000000000000000eca7a2f8618d6f',
              },
            },
          },
          creation: {
            list: [],
            values: {},
          },
        },
      });
    });

    it('should verify a Vyper 0.3.7 contract with legacy immutables', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Vyper',
        'legacyImmutables_0_3_7',
      );
      const immutableAddress = await signer.getAddress();
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
        [immutableAddress],
      );

      const vyperCompilation = await createVyperCompilation(
        contractFolderPath,
        '0.3.7+commit.6020b8bb',
      );

      const verification = new Verification(
        vyperCompilation,
        sourcifyChainHardhat,
        contractAddress,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'partial',
          creationMatch: null,
        },
        transformations: {
          runtime: {
            list: [
              {
                type: 'insert',
                reason: 'immutable',
                offset: 88,
                id: '0',
              },
            ],
            values: {
              immutables: {
                '0': `0x${'0'.repeat(24)}${immutableAddress
                  .slice(2)
                  .toLowerCase()}`,
              },
            },
          },
          creation: {
            list: [],
            values: {},
          },
        },
      });
    });

    it('should add constructor transformation with correct offset and arguments for Vyper contract', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Vyper',
        'withImmutables',
      );
      const contractFileName = 'test.vy';
      const vyperContent = await fs.promises.readFile(
        path.join(contractFolderPath, contractFileName),
      );

      const constructorArg = 5;
      const { contractAddress, txHash } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
        [constructorArg],
      );

      const vyperCompilation = new VyperCompilation(
        vyperCompiler,
        '0.4.0+commit.e9db8d9f',
        {
          language: 'Vyper',
          sources: {
            [contractFileName]: {
              content: vyperContent.toString(),
            },
          },
          settings: {
            evmVersion: 'london',
            optimize: 'codesize',
            outputSelection: {
              '*': ['evm.bytecode'],
            },
          },
        },
        {
          path: contractFileName,
          name: contractFileName.split('.')[0],
        },
      );

      const verification = new Verification(
        vyperCompilation,
        sourcifyChainHardhat,
        contractAddress,
        txHash,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'partial',
          creationMatch: 'partial',
        },
        transformations: {
          creation: {
            list: [
              {
                type: 'insert',
                reason: 'constructorArguments',
                offset: 245,
              },
            ],
            values: {
              constructorArguments:
                '0x0000000000000000000000000000000000000000000000000000000000000005',
            },
          },
        },
      });
    });

    it('should fail to verify when using wrong Vyper contract', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Vyper',
        'testcontract',
      );
      const wrongContractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Vyper',
        'testcontract2',
      );
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const vyperCompilation = await createVyperCompilation(
        wrongContractFolderPath,
        '0.3.10+commit.91361694',
      );

      const verification = new Verification(
        vyperCompilation,
        sourcifyChainHardhat,
        contractAddress,
      );

      await expect(verification.verify())
        .to.eventually.be.rejectedWith()
        .and.have.property('code', 'no_match');
    });

    it('should verify a Vyper contract with storage_layout_overrides and include it in the export', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Vyper',
        'withStorageLayout',
      );
      const { contractAddress, txHash } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const contractFileName = 'test.vy';
      const contractContent = fs.readFileSync(
        path.join(contractFolderPath, contractFileName),
        'utf8',
      );

      const storageLayoutOverrides = {
        [contractFileName]: {
          a: { type: 'uint256', slot: 1, n_slots: 1 },
          b: { type: 'uint256', slot: 0, n_slots: 1 },
        },
      };

      const compilation = new VyperCompilation(
        vyperCompiler,
        '0.4.1+commit.8a93dd27',
        {
          language: 'Vyper',
          sources: {
            [contractFileName]: { content: contractContent },
          },
          settings: {
            evmVersion: 'cancun',
            outputSelection: { '*': ['evm.bytecode'] },
          },
          storage_layout_overrides: storageLayoutOverrides,
        },
        {
          name: contractFileName.split('.')[0],
          path: contractFileName,
        },
      );

      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
        txHash,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'partial',
          creationMatch: 'perfect',
        },
      });

      const exported = verification.export();
      expect(exported.compilation.additionalInput).to.deep.equal({
        storage_layout_overrides: storageLayoutOverrides,
      });
    });

    it('should export Vyper storage layout and sourceMaps', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Vyper',
        'withStorageLayout',
      );
      const { contractAddress, txHash } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
      );

      const contractFileName = 'test.vy';
      const contractContent = fs.readFileSync(
        path.join(contractFolderPath, contractFileName),
        'utf8',
      );

      const compilation = new VyperCompilation(
        vyperCompiler,
        '0.4.1+commit.8a93dd27',
        {
          language: 'Vyper',
          sources: {
            [contractFileName]: { content: contractContent },
          },
          settings: {
            evmVersion: 'cancun',
            outputSelection: { '*': ['evm.bytecode'] },
          },
          storage_layout_overrides: {
            [contractFileName]: {
              a: { type: 'uint256', slot: 1, n_slots: 1 },
              b: { type: 'uint256', slot: 0, n_slots: 1 },
            },
          },
        },
        {
          name: contractFileName.split('.')[0],
          path: contractFileName,
        },
      );

      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
        txHash,
      );
      await verification.verify();

      const exported = verification.export();

      expect(
        exported.compilation.contractCompilerOutput.storageLayout,
      ).to.deep.equal({
        a: { type: 'uint256', slot: 1, n_slots: 1 },
        b: { type: 'uint256', slot: 0, n_slots: 1 },
      });

      expect(exported.compilation.contractCompilerOutput.evm.bytecode.sourceMap)
        .to.be.an('object')
        .and.to.have.property('pc_pos_map');
      expect(
        exported.compilation.contractCompilerOutput.evm.deployedBytecode
          .sourceMap,
      )
        .to.be.an('object')
        .and.to.have.property('pc_pos_map');
    });

    it('should handle Vyper contracts with different auxdata versions', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Vyper',
        'testcontract',
      );
      const { contractAddress, txHash } = await deployFromAbiAndBytecode(
        signer,
        path.join(contractFolderPath, 'wrongAuxdata'),
      );

      const vyperCompilation = await createVyperCompilation(
        contractFolderPath,
        '0.3.10+commit.91361694',
      );

      const verification = new Verification(
        vyperCompilation,
        sourcifyChainHardhat,
        contractAddress,
        txHash,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'partial',
          creationMatch: 'partial',
        },
        transformations: {
          creation: {
            list: [
              {
                type: 'replace',
                reason: 'cborAuxdata',
                offset: 158,
                id: '1',
              },
            ],
            values: {
              cborAuxdata: {
                '1': '0x84188f8000a1657679706572830003090012',
              },
            },
          },
        },
      });
    });
  });

  describe('Creation transaction matching tests', () => {
    // https://github.com/argotorg/sourcify/pull/1623
    it('should verify a contract partially with the creation bytecode after transformation fields are normalized', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'Constructor',
      );
      const { contractAddress, txHash } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
        ['12345'],
      );

      const modifiedContractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'ConstructorModified',
      );

      const compilation = await getCompilationFromMetadata(
        modifiedContractFolderPath,
      );
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
        txHash,
      );
      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'partial',
          creationMatch: 'partial',
        },
        transformations: {
          creation: {
            list: [
              {
                type: 'replace',
                reason: 'cborAuxdata',
                offset: 279,
                id: '1',
              },
              {
                type: 'insert',
                reason: 'constructorArguments',
                offset: 332,
              },
            ],
            values: {
              cborAuxdata: {
                '1': '0xa26469706673582212208a693a7ed29129e25fc67a65f83955fb3d86f5fbc378940d697827714b955df564736f6c634300081a0033',
              },
              constructorArguments:
                '0x0000000000000000000000000000000000000000000000000000000000003039',
            },
          },
        },
      });
    });

    it('should return null creationMatch when the wrong creation tx hash is passed', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'WithImmutables',
      );
      const { contractAddress } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
        ['12345'],
      );

      // Deploy another contract to get a different transaction hash
      const { txHash: wrongTxHash } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
        ['12345'],
      );

      const compilation = await getCompilationFromMetadata(contractFolderPath);
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
        wrongTxHash,
      );

      await verification.verify();

      expectVerification(verification, {
        status: {
          runtimeMatch: 'perfect',
          creationMatch: null,
        },
      });
    });

    it('should fail verification when trying to maliciously verify with creation bytecode that startsWith the creatorTx input', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'WithImmutables',
      );
      const maliciousContractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'WithImmutablesCreationBytecodeAttack',
      );

      const { contractAddress, txHash } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
        ['12345'],
      );

      const compilation = await getCompilationFromMetadata(
        maliciousContractFolderPath,
      );
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
        txHash,
      );

      await expect(verification.verify())
        .to.eventually.be.rejectedWith()
        .and.have.property('code', 'bytecode_length_mismatch');

      expectVerification(verification, {
        status: {
          runtimeMatch: null,
          creationMatch: null,
        },
      });
    });

    it('should fail verification when using an abstract contract', async () => {
      const contractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'WithImmutables',
      );
      const abstractContractFolderPath = path.join(
        __dirname,
        '..',
        'sources',
        'AbstractCreationBytecodeAttack',
      );

      const { contractAddress, txHash } = await deployFromAbiAndBytecode(
        signer,
        contractFolderPath,
        ['12345'],
      );

      const compilation = await getCompilationFromMetadata(
        abstractContractFolderPath,
      );
      const verification = new Verification(
        compilation,
        sourcifyChainHardhat,
        contractAddress,
        txHash,
      );

      await expect(verification.verify())
        .to.eventually.be.rejectedWith()
        .and.have.property('code', 'compiled_bytecode_is_zero');
    });

    describe('factory creation tx whose deployed code differs from the code at the address', () => {
      const content = `// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

contract Remover {
    fallback() external {
        selfdestruct(payable(msg.sender));
    }
}

contract First {
    constructor(address remover) {
        (bool success, ) = remover.delegatecall("");
        require(success);
    }

    function value() external pure returns (uint256) {
        return 1;
    }
}

contract Second {
    function value() external pure returns (uint256) {
        return 2;
    }
}

contract Deployer {
    event Created(address child);

    function deploy(bytes memory initCode) external {
        address child;
        assembly {
            child := create(0, add(initCode, 0x20), mload(initCode))
        }
        require(child != address(0));
        emit Created(child);
        selfdestruct(payable(msg.sender));
    }
}

contract Runner {
    function run(bytes32 salt, bytes memory initCode) external {
        Deployer deployer = new Deployer{salt: salt}();
        deployer.deploy(initCode);
    }
}
`;
      const jsonInput = {
        language: 'Solidity',
        sources: { 'Recreated.sol': { content } },
        settings: {
          optimizer: { enabled: false, runs: 200 },
          outputSelection: { '*': { '*': ['*'] } },
        },
      } as unknown as SolidityJsonInput;
      const makeCompilation = (name: string) =>
        new SolidityCompilation(solc, '0.8.26+commit.8a97fa7a', jsonInput, {
          name,
          path: 'Recreated.sol',
        });

      // This chain reads callTracer traces from the Hardhat node
      const sourcifyChainHardhatWithTraces = new SourcifyChain({
        ...hardhatChain,
        rpcs: [
          {
            rpc: `http://localhost:${HARDHAT_PORT}`,
            traceSupport: 'debug_traceTransaction',
          },
        ],
      });

      // A raw call avoids the short result cache of ethers
      const getCode = (address: string) =>
        sourcifyChainHardhat.rpcs[0].provider!.send('eth_getCode', [
          address,
          'latest',
        ]);

      let runner: Contract;
      let deployerInterface: Interface;
      let secondInitCode: string;
      let address: string;
      let firstTxHash: string;
      let secondTxHash: string;

      const deploy = async (name: string, args: unknown[] = []) => {
        const compilation = makeCompilation(name);
        await compilation.compile();
        return deployCompiledContract(signer, compilation, args);
      };

      const runRunner = async (salt: string, initCode: string) => {
        const tx = await runner.run(salt, initCode);
        const receipt = await tx.wait();
        const createdLog = receipt.logs
          .map((log: Log) => deployerInterface.parseLog(log))
          .find((parsed: LogDescription | null) => parsed?.name === 'Created');
        return {
          childAddress: createdLog.args.child as string,
          txHash: tx.hash as string,
        };
      };

      before(async () => {
        const { contractAddress: removerAddress } = await deploy('Remover');
        const { contractAddress: runnerAddress } = await deploy('Runner');
        const runnerCompilation = makeCompilation('Runner');
        await runnerCompilation.compile();
        runner = new Contract(
          runnerAddress,
          (runnerCompilation.contractCompilerOutput as any).abi,
          signer,
        );
        const deployerCompilation = makeCompilation('Deployer');
        await deployerCompilation.compile();
        deployerInterface = new Interface(
          (deployerCompilation.contractCompilerOutput as any).abi,
        );

        const firstCompilation = makeCompilation('First');
        await firstCompilation.compile();
        const firstInitCode =
          firstCompilation.creationBytecode +
          AbiCoder.defaultAbiCoder()
            .encode(['address'], [removerAddress])
            .slice(2);

        const secondCompilation = makeCompilation('Second');
        await secondCompilation.compile();
        secondInitCode = secondCompilation.creationBytecode;
        // Both contracts have runtime code of the same length.
        expect(secondCompilation.runtimeBytecode.length).to.equal(
          firstCompilation.runtimeBytecode.length,
        );

        const salt = '0x' + '11'.repeat(32);
        // The first tx creates and removes the contract.
        const first = await runRunner(salt, firstInitCode);
        expect(await getCode(first.childAddress)).to.equal('0x');

        // The second tx creates other code at the same address.
        const second = await runRunner(salt, secondInitCode);
        expect(second.childAddress).to.equal(first.childAddress);
        expect(await getCode(second.childAddress)).to.equal(
          secondCompilation.runtimeBytecode,
        );

        address = second.childAddress;
        firstTxHash = first.txHash;
        secondTxHash = second.txHash;
      });

      it('should reject a factory creation tx whose deployed code differs from the code at the address', async () => {
        const verification = new Verification(
          makeCompilation('First'),
          sourcifyChainHardhatWithTraces,
          address,
          firstTxHash,
        );
        await expect(verification.verify())
          .to.eventually.be.rejectedWith()
          .and.have.property('code', 'no_match');
        expectVerification(verification, {
          status: { runtimeMatch: null, creationMatch: null },
        });
      });

      it('should drop the creation data of that tx and keep the runtime match of the code at the address', async () => {
        const verification = new Verification(
          makeCompilation('Second'),
          sourcifyChainHardhatWithTraces,
          address,
          firstTxHash,
        );
        await verification.verify();
        expectVerification(verification, {
          status: { runtimeMatch: 'perfect', creationMatch: null },
        });
        expect(verification.deploymentInfo.txHash).to.be.undefined;
        expect(verification.deploymentInfo.blockNumber).to.be.undefined;
        expect(verification.deploymentInfo.deployer).to.be.undefined;
      });

      it('should keep the creation match of the tx that created the code at the address', async () => {
        const verification = new Verification(
          makeCompilation('Second'),
          sourcifyChainHardhatWithTraces,
          address,
          secondTxHash,
        );
        await verification.verify();
        expectVerification(verification, {
          status: { runtimeMatch: 'perfect', creationMatch: 'perfect' },
        });
      });

      it('should keep the creation match of a contract that a factory created once', async () => {
        const salt = '0x' + '22'.repeat(32);
        const { childAddress, txHash } = await runRunner(salt, secondInitCode);

        const verification = new Verification(
          makeCompilation('Second'),
          sourcifyChainHardhatWithTraces,
          childAddress,
          txHash,
        );
        await verification.verify();
        expectVerification(verification, {
          status: { runtimeMatch: 'perfect', creationMatch: 'perfect' },
        });
      });
    });
  });
});
