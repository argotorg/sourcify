import { expect, use } from 'chai';
import {
  DEFAULT_IPFS_GATEWAY,
  FETCH_MISSING_DEADLINE_MS,
  SolidityMetadataContract,
} from '../../src/Validation/SolidityMetadataContract';
import { SolidityCompilation } from '../../src/Compilation/SolidityCompilation';
import { solc } from '../utils';
import { id as keccak256str } from 'ethers';
import nock from 'nock';
import type { ISolidityCompiler } from '../../src/Compilation/CompilationTypes';
import type { Metadata } from '@ethereum-sourcify/compilers-types';
import type { PathContent } from '../../src';
import { getErrorMessageFromCode } from '../../src';
import chaiAsPromised from 'chai-as-promised';
import sinon from 'sinon';

use(chaiAsPromised);

describe('SolidityMetadataContract', () => {
  let validMetadata: Metadata;
  let validSourceContent: string;
  let validSourcePath: string;
  let validSources: PathContent[];
  let validName: string;

  beforeEach(() => {
    // Setup sample source content and calculate its hash
    validSourcePath = 'contracts/Storage.sol';
    validName = 'Storage';
    validSourceContent = `
      // SPDX-License-Identifier: MIT
      pragma solidity ^0.8.0;

      contract Storage {
          uint256 number;

          function store(uint256 num) public {
              number = num;
          }

          function retrieve() public view returns (uint256){
              return number;
          }
      }`;
    const sourceHash = keccak256str(validSourceContent);

    // Create sample metadata
    validMetadata = {
      compiler: {
        version: '0.8.0',
      },
      language: 'Solidity',
      output: {
        abi: [],
        devdoc: {
          kind: 'dev',
          methods: {},
          version: 1,
        },
        userdoc: {
          kind: 'user',
          methods: {},
          version: 1,
        },
      },
      settings: {
        compilationTarget: {
          [validSourcePath]: validName,
        },
        evmVersion: 'london',
        libraries: {},
        metadata: {
          bytecodeHash: 'ipfs',
        },
        optimizer: {
          enabled: false,
          runs: 200,
        },
      },
      sources: {
        [validSourcePath]: {
          keccak256: sourceHash,
          urls: [],
        },
      },
      version: 1,
    };

    validSources = [
      {
        path: validSourcePath,
        content: validSourceContent,
      },
    ];
  });

  describe('constructor', () => {
    it('should correctly initialize all properties with valid metadata and sources', () => {
      const contract = new SolidityMetadataContract(
        validMetadata,
        validSources,
      );

      expect(contract.metadata).to.deep.equal(validMetadata);
      expect(contract.name).to.equal(validName);
      expect(contract.path).to.equal(validSourcePath);
      expect(contract.providedSources).to.deep.equal(validSources);
      expect(contract.providedSourcesByHash).to.be.instanceOf(Map);
      expect(contract.providedSourcesByHash.size).to.equal(1);
      const sourceHash = keccak256str(validSourceContent);
      expect(contract.providedSourcesByHash.get(sourceHash)).to.deep.equal(
        validSources[0],
      );
      expect(contract.foundSources).to.deep.equal({
        [validSourcePath]: validSourceContent,
      });
      expect(Object.keys(contract.missingSources)).to.be.empty;
      expect(Object.keys(contract.invalidSources)).to.be.empty;
      expect(contract.unusedSourceFiles).to.deep.equal([]);
      expect(contract.metadataPathToProvidedFilePath).to.deep.equal({
        [validSourcePath]: validSourcePath,
      });
      expect(contract.compilation).to.be.null;
      expect(contract.solcJsonInput).to.exist;
      expect(contract.solcJsonInput?.language).to.equal('Solidity');
      expect(contract.solcJsonInput?.sources).to.deep.equal({
        [validSourcePath]: {
          content: validSourceContent,
        },
      });
      expect(contract.solcJsonInput?.settings).to.not.have.property(
        'compilationTarget',
      );
      expect(contract.solcJsonInput?.settings.evmVersion).to.equal(
        validMetadata.settings.evmVersion,
      );
      expect(contract.solcJsonInput?.settings.optimizer).to.deep.equal(
        validMetadata.settings.optimizer,
      );
    });

    it('should handle missing sources', () => {
      const contract = new SolidityMetadataContract(validMetadata, []);
      expect(Object.keys(contract.missingSources)).to.have.lengthOf(1);
      expect(contract.missingSources[validSourcePath]).to.exist;
    });

    it('should mark sources with non-matching hashes as missing', () => {
      const invalidContent = 'invalid content';
      const invalidSources = [
        {
          path: validSourcePath,
          content: invalidContent,
        },
      ];
      const contract = new SolidityMetadataContract(
        validMetadata,
        invalidSources,
      );
      expect(Object.keys(contract.missingSources)).to.have.lengthOf(1);
      expect(contract.missingSources[validSourcePath]).to.exist;
      expect(Object.keys(contract.invalidSources)).to.be.empty;
    });

    it('should handle invalid source content in metadata', () => {
      const invalidMetadata = { ...validMetadata };
      const invalidContent = 'invalid content';
      const expectedHash = keccak256str(validSourceContent);
      const calculatedHash = keccak256str(invalidContent);
      invalidMetadata.sources[validSourcePath].content = invalidContent;

      const contract = new SolidityMetadataContract(invalidMetadata, []);
      expect(Object.keys(contract.invalidSources)).to.have.lengthOf(1);
      expect(contract.invalidSources[validSourcePath]).to.exist;
      expect(contract.invalidSources[validSourcePath].msg).to.include(
        "don't match",
      );
      expect(contract.invalidSources[validSourcePath].expectedHash).to.equal(
        expectedHash,
      );
      expect(contract.invalidSources[validSourcePath].calculatedHash).to.equal(
        calculatedHash,
      );
    });
  });

  describe('handleInlinerBug', () => {
    it('should remove inliner setting for affected versions', () => {
      const affectedVersions = ['0.8.2', '0.8.3', '0.8.4'];

      for (const version of affectedVersions) {
        const metadataWithAffectedVersion = { ...validMetadata };
        metadataWithAffectedVersion.compiler.version = version;
        metadataWithAffectedVersion.settings.optimizer = {
          enabled: true,
          runs: 200,
          details: {
            inliner: true,
          },
        };

        const contract = new SolidityMetadataContract(
          metadataWithAffectedVersion,
          validSources,
        );
        contract.createJsonInputFromMetadata();
        expect(contract.solcJsonInput?.settings?.optimizer?.details?.inliner).to
          .be.undefined;
      }
    });

    it('should keep inliner setting for unaffected versions', () => {
      const unaffectedVersions = ['0.8.1', '0.8.5', '0.8.0'];

      for (const version of unaffectedVersions) {
        const metadataWithUnaffectedVersion = { ...validMetadata };
        metadataWithUnaffectedVersion.compiler.version = version;
        metadataWithUnaffectedVersion.settings.optimizer = {
          enabled: true,
          runs: 200,
          details: {
            inliner: true,
          },
        };

        const contract = new SolidityMetadataContract(
          metadataWithUnaffectedVersion,
          validSources,
        );
        contract.createJsonInputFromMetadata();
        expect(contract.solcJsonInput?.settings?.optimizer?.details?.inliner).to
          .be.true;
      }
    });
  });

  describe('compilationTarget', () => {
    it('should handle invalid compilation target', () => {
      const metadata = {
        ...validMetadata,
        settings: {
          ...validMetadata.settings,
          compilationTarget: {
            'contract1.sol': 'Contract1',
            'contract2.sol': 'Contract2',
          },
        },
      };
      expect(
        () => new SolidityMetadataContract(metadata, validSources),
      ).to.throw(
        getErrorMessageFromCode({
          code: 'invalid_compilation_target',
          compilationTargets: ['contract1.sol', 'contract2.sol'],
        }),
      );
    });
  });

  describe('generateSourceVariations', () => {
    it('should generate variations with different line endings', () => {
      const content = 'line1\nline2\r\nline3\rline4';
      const sources = [
        {
          path: validSourcePath,
          content,
        },
      ];

      const contract = new SolidityMetadataContract(validMetadata, sources);
      contract.generateSourceVariations();

      const variations = Array.from(contract.providedSourcesByHash.values());
      expect(variations.length).to.be.greaterThan(1);
      variations.forEach((variation) => {
        expect(variation.path).to.equal(validSourcePath);
      });
    });
  });

  describe('handleLibraries', () => {
    it('should handle pre-0.7.5 library format', () => {
      const metadata = {
        ...validMetadata,
        settings: {
          ...validMetadata.settings,
          libraries: {
            ERC20: '0x1234567890123456789012345678901234567890',
          },
        },
      };
      const contract = new SolidityMetadataContract(metadata, validSources);
      contract.createJsonInputFromMetadata();
      expect(
        contract.solcJsonInput?.settings?.libraries?.[''] as any,
      ).to.deep.equal({
        ERC20: '0x1234567890123456789012345678901234567890',
      });
    });

    it('should handle post-0.7.5 library format', () => {
      const metadata = {
        ...validMetadata,
        settings: {
          ...validMetadata.settings,
          libraries: {
            'contracts/Library.sol:ERC20':
              '0x1234567890123456789012345678901234567890',
          },
        },
      };
      const contract = new SolidityMetadataContract(metadata, validSources);
      contract.createJsonInputFromMetadata();
      expect(
        contract.solcJsonInput?.settings?.libraries?.[
          'contracts/Library.sol'
        ] as any,
      ).to.deep.equal({
        ERC20: '0x1234567890123456789012345678901234567890',
      });
    });

    it('should handle ":" inside library paths correctly', () => {
      const metadata = {
        ...validMetadata,
        settings: {
          ...validMetadata.settings,
          libraries: {
            'contracts/path:with:colons.sol:LibraryName':
              '0x1234567890123456789012345678901234567890',
          },
        },
      };
      const contract = new SolidityMetadataContract(metadata, validSources);
      contract.createJsonInputFromMetadata();
      expect(
        contract.solcJsonInput?.settings?.libraries?.[
          'contracts/path:with:colons.sol'
        ] as any,
      ).to.deep.equal({
        LibraryName: '0x1234567890123456789012345678901234567890',
      });
    });
  });

  describe('createJsonInputFromMetadata', () => {
    it('should throw error when there are missing sources', () => {
      const contract = new SolidityMetadataContract(validMetadata, []);
      expect(() => contract.createJsonInputFromMetadata()).to.throw(
        getErrorMessageFromCode({
          code: 'missing_or_invalid_source',
          missingSources: [validSourcePath],
          invalidSources: [],
        }),
      );
    });

    it('should throw error when there are invalid sources', () => {
      const invalidSources = [
        {
          path: validSourcePath,
          content: 'invalid content',
        },
      ];
      const contract = new SolidityMetadataContract(
        validMetadata,
        invalidSources,
      );
      expect(() => contract.createJsonInputFromMetadata()).to.throw(
        getErrorMessageFromCode({
          code: 'missing_or_invalid_source',
          missingSources: [validSourcePath],
          invalidSources: [],
        }),
      );
    });
  });

  describe('createCompilation', () => {
    afterEach(() => {
      nock.cleanAll();
    });

    it('should create compilation when sources are available', async () => {
      const contract = new SolidityMetadataContract(
        validMetadata,
        validSources,
      );
      const mockCompiler: ISolidityCompiler = {
        compile: async () => ({
          contracts: {},
          sources: {},
          errors: [],
        }),
      };
      const compilation = await contract.createCompilation(mockCompiler);
      expect(compilation).to.exist;
      expect(compilation.compiler).to.equal(mockCompiler);
      expect(compilation.compilerVersion).to.equal(
        validMetadata.compiler.version,
      );
      expect(compilation.compilationTarget).to.deep.equal({
        name: validName,
        path: validSourcePath,
      });
    });

    it('should fetch missing sources before creating compilation', async () => {
      // Create metadata with IPFS source URL
      const ipfsMetadata = { ...validMetadata };
      const ipfsHash = 'QmTest';
      ipfsMetadata.sources[validSourcePath].urls = [`dweb:/ipfs/${ipfsHash}`];

      // Setup mock IPFS response
      nock(new URL(DEFAULT_IPFS_GATEWAY).origin)
        .get(`/ipfs/${ipfsHash}`)
        .reply(200, validSourceContent);

      const contract = new SolidityMetadataContract(ipfsMetadata, []);
      expect(Object.keys(contract.missingSources)).to.have.lengthOf(1);

      const mockCompiler: ISolidityCompiler = {
        compile: async () => ({
          contracts: {},
          sources: {},
          errors: [],
        }),
      };

      const compilation = await contract.createCompilation(mockCompiler);

      // Verify missing sources were fetched
      expect(Object.keys(contract.missingSources)).to.be.empty;
      expect(contract.foundSources[validSourcePath]).to.equal(
        validSourceContent,
      );

      // Verify compilation was created successfully
      expect(compilation).to.exist;
      expect(compilation.compiler).to.equal(mockCompiler);
      expect(compilation.compilerVersion).to.equal(
        ipfsMetadata.compiler.version,
      );
    });
  });

  describe('fetchMissing', () => {
    afterEach(() => {
      nock.cleanAll();
      sinon.restore();
    });

    it('does not fetch a file name that only contains github.com', async () => {
      const metadata = { ...validMetadata };
      const fileName = 'http://172.17.0.1:9000/private-endpoint?x=github.com';
      metadata.sources = {
        [fileName]: {
          keccak256: keccak256str(validSourceContent),
          urls: [],
        },
      };
      const fetchSpy = sinon.spy(global, 'fetch');

      const contract = new SolidityMetadataContract(metadata, []);
      await expect(contract.fetchMissing()).to.be.eventually.rejectedWith(
        getErrorMessageFromCode({
          code: 'missing_source',
          missingSources: [fileName],
        }),
      );
      expect(fetchSpy.called).to.be.false;
    });

    it('does not fetch a source without keccak256', async () => {
      const metadata = { ...validMetadata };
      const githubPath =
        'https://github.com/test/repo/blob/main/contracts/Storage.sol';
      metadata.sources = {
        [githubPath]: {
          urls: ['dweb:/ipfs/QmTest'],
        } as any,
      };
      const fetchSpy = sinon.spy(global, 'fetch');

      const contract = new SolidityMetadataContract(metadata, []);
      await expect(contract.fetchMissing()).to.be.eventually.rejectedWith(
        getErrorMessageFromCode({
          code: 'missing_source',
          missingSources: [githubPath],
        }),
      );
      expect(fetchSpy.called).to.be.false;
    });

    it('should fetch missing sources from GitHub', async () => {
      const githubMetadata = { ...validMetadata };
      const githubPath =
        'https://github.com/test/repo/blob/main/contracts/Storage.sol';

      // Use the GitHub URL as the source path in metadata
      githubMetadata.sources = {
        [githubPath]: {
          keccak256: keccak256str(validSourceContent),
          urls: [], // URLs array can be empty since the GitHub path is in the filename
        },
      };

      nock('https://raw.githubusercontent.com')
        .get('/test/repo/main/contracts/Storage.sol')
        .reply(200, validSourceContent);

      const contract = new SolidityMetadataContract(githubMetadata, []);
      expect(Object.keys(contract.missingSources)).to.have.lengthOf(1);

      await contract.fetchMissing();
      expect(Object.keys(contract.missingSources)).to.be.empty;
      expect(contract.foundSources[githubPath]).to.equal(validSourceContent);
    });

    it('should fetch missing sources from IPFS', async () => {
      const ipfsMetadata = { ...validMetadata };
      const ipfsHash = 'QmTest';
      ipfsMetadata.sources[validSourcePath].urls = [`dweb:/ipfs/${ipfsHash}`];

      nock(new URL(DEFAULT_IPFS_GATEWAY).origin)
        .get(`/ipfs/${ipfsHash}`)
        .reply(200, validSourceContent);

      const contract = new SolidityMetadataContract(ipfsMetadata, []);
      expect(Object.keys(contract.missingSources)).to.have.lengthOf(1);

      await contract.fetchMissing();
      expect(Object.keys(contract.missingSources)).to.be.empty;
      expect(contract.foundSources[validSourcePath]).to.equal(
        validSourceContent,
      );
    });

    it('does not fetch an IPFS URL with an invalid CID', async () => {
      const fetchSpy = sinon.spy(
        async () => new Response(validSourceContent, { status: 200 }),
      );
      sinon.replace(global, 'fetch', fetchSpy as unknown as typeof fetch);

      for (const cid of [
        '../api/v0/id',
        'QmTest/../../admin',
        'QmTest?filename=x',
        'QmTest#fragment',
        '%2e%2e%2fadmin',
        '',
      ]) {
        const metadata = { ...validMetadata };
        metadata.sources = {
          [validSourcePath]: {
            ...validMetadata.sources[validSourcePath],
            urls: [`dweb:/ipfs/${cid}`],
          },
        };
        const contract = new SolidityMetadataContract(metadata, []);
        await expect(contract.fetchMissing(), cid).to.be.eventually.rejected;
      }
      expect(fetchSpy.called).to.be.false;
    });

    it('does not start a fetch after the deadline', async () => {
      const clock = sinon.useFakeTimers({ toFake: ['Date'] });
      const fetchSpy = sinon.spy(async () => {
        clock.tick(FETCH_MISSING_DEADLINE_MS * 0.6);
        return new Response(null, { status: 404 });
      });
      sinon.replace(global, 'fetch', fetchSpy as unknown as typeof fetch);

      const metadata = { ...validMetadata };
      metadata.sources = {};
      for (const name of ['A.sol', 'B.sol', 'C.sol']) {
        metadata.sources[name] = {
          ...validMetadata.sources[validSourcePath],
          urls: ['dweb:/ipfs/QmTest'],
        };
      }
      const contract = new SolidityMetadataContract(metadata, []);
      expect(Object.keys(contract.missingSources)).to.have.lengthOf(3);

      await expect(contract.fetchMissing()).to.be.eventually.rejected;
      expect(fetchSpy.callCount).to.equal(2);
    });

    it('should throw error when sources cannot be fetched', async () => {
      const contract = new SolidityMetadataContract(validMetadata, []);
      expect(Object.keys(contract.missingSources)).to.have.lengthOf(1);

      nock(new URL(DEFAULT_IPFS_GATEWAY).origin).get(/.*/).reply(404);

      await expect(contract.fetchMissing()).to.be.eventually.rejectedWith(
        getErrorMessageFromCode({
          code: 'missing_source',
          missingSources: [validSourcePath],
        }),
      );
    });
  });

  describe('tryToFindPerfectMetadata', () => {
    it('should not hang on a whitespace-only source', async () => {
      const whitespaceContent = '\n';
      const metadata = {
        ...validMetadata,
        sources: {
          [validSourcePath]: {
            keccak256: keccak256str(whitespaceContent),
            urls: ['dweb:/ipfs/QmPlaceholder'],
          },
        },
      };
      const contract = new SolidityMetadataContract(metadata, [
        { path: validSourcePath, content: whitespaceContent },
      ]);
      expect(contract.foundSources[validSourcePath]).to.equal(
        whitespaceContent,
      );

      // Any runtime bytecode with a Solidity cbor auxdata works.
      // The ipfs hash in it does not need to match.
      const runtimeBytecode =
        '0x6080604052' +
        `a2646970667358221220${'11'.repeat(32)}64736f6c63430008110033`;

      await expect(
        contract.tryToFindPerfectMetadata(runtimeBytecode),
      ).to.eventually.equal(false);
    });

    describe('with real compilations', () => {
      const VERSIONS = {
        '0.4.26': '0.4.26+commit.4563c3fc',
        '0.5.17': '0.5.17+commit.d19bba13',
        '0.8.4': '0.8.4+commit.c7e474f2',
        '0.8.26': '0.8.26+commit.8a97fa7a',
      };

      const compile = async (
        version: string,
        sources: Record<string, string>,
        target: { name: string; path: string },
        useLiteralContent: boolean,
      ) => {
        const compilation = new SolidityCompilation(
          solc,
          version,
          {
            language: 'Solidity',
            sources: Object.fromEntries(
              Object.entries(sources).map(([path, content]) => [
                path,
                { content },
              ]),
            ),
            settings: {
              optimizer: { enabled: false, runs: 200 },
              outputSelection: {},
              ...(useLiteralContent ? { metadata: { useLiteralContent } } : {}),
            },
          },
          target,
        );
        await compilation.compile();
        return compilation;
      };

      // The deployed contract was compiled from the sources with CRLF line
      // endings. The user submits the LF sources with the metadata of the LF
      // compilation.
      const findCrlfVariation = async (
        version: string,
        lfSources: Record<string, string>,
        target: { name: string; path: string },
        {
          useLiteralContent = false,
          withMetadataText = true,
        }: { useLiteralContent?: boolean; withMetadataText?: boolean } = {},
      ) => {
        const crlfSources = Object.fromEntries(
          Object.entries(lfSources).map(([path, content]) => [
            path,
            content.replace(/\n/g, '\r\n'),
          ]),
        );
        const deployed = await compile(
          version,
          crlfSources,
          target,
          useLiteralContent,
        );
        const submitted = await compile(
          version,
          lfSources,
          target,
          useLiteralContent,
        );
        const contract = new SolidityMetadataContract(
          submitted.metadata!,
          Object.entries(lfSources).map(([path, content]) => ({
            path,
            content,
          })),
          withMetadataText ? submitted.metadataText : undefined,
        );
        const found = await contract.tryToFindPerfectMetadata(
          deployed.runtimeBytecode,
        );
        return { found, contract, deployed, crlfSources };
      };

      const expectCrlfVariationFound = async (
        version: string,
        lfSources: Record<string, string>,
        target: { name: string; path: string },
        useLiteralContent = false,
      ) => {
        const { found, contract, deployed, crlfSources } =
          await findCrlfVariation(version, lfSources, target, {
            useLiteralContent,
          });
        expect(found).to.equal(true);
        // The new text is byte for byte the text that solc wrote for the
        // deployed contract
        expect(contract.metadataText).to.equal(deployed.metadataText);
        expect(contract.metadata).to.deep.equal(deployed.metadata);
        for (const path of Object.keys(lfSources)) {
          expect(contract.foundSources[path]).to.equal(crlfSources[path]);
        }
      };

      const cafe = {
        'Cafe.sol': [
          '// SPDX-License-Identifier: MIT',
          'pragma solidity >=0.4.0;',
          '/// @notice It’s café time \u{1F600}',
          'contract Cafe {',
          '  /// @notice It’s café time',
          '  function f() external pure returns (uint256) { return 1; }',
          '}',
          '',
        ].join('\n'),
      };
      const cafeTarget = { name: 'Cafe', path: 'Cafe.sol' };

      // DOMAIN_SEPARATOR() comes before allowance() in byte order, but after
      // it in a case-insensitive order.
      const permit = {
        'Permit.sol': [
          'pragma solidity >=0.6.0;',
          'contract Permit {',
          '  /// @notice the separator',
          '  function DOMAIN_SEPARATOR() external pure returns (bytes32) { return 0; }',
          '  /// @notice the allowance',
          '  function allowance() external pure returns (uint256) { return 1; }',
          '}',
          '',
        ].join('\n'),
      };
      const permitTarget = { name: 'Permit', path: 'Permit.sol' };

      for (const version of [VERSIONS['0.8.4'], VERSIONS['0.8.26']]) {
        it(`should find the variation with non-ASCII NatSpec (${version}, ipfs)`, async () => {
          await expectCrlfVariationFound(version, cafe, cafeTarget);
        });
      }

      it('should find the variation with non-ASCII NatSpec (0.5.17, bzzr1)', async () => {
        await expectCrlfVariationFound(VERSIONS['0.5.17'], cafe, cafeTarget);
      });

      it('should find the variation with non-ASCII NatSpec (0.4.26, bzzr0)', async () => {
        await expectCrlfVariationFound(VERSIONS['0.4.26'], cafe, cafeTarget);
      });

      it('should find the variation with a source larger than 4096 bytes (0.4.26, bzzr0)', async () => {
        await expectCrlfVariationFound(
          VERSIONS['0.4.26'],
          {
            'Big.sol':
              'pragma solidity >=0.4.0;\n// ' +
              'x'.repeat(5000) +
              '\ncontract Big {\n  function f() external pure returns (uint256) { return 1; }\n}\n',
          },
          { name: 'Big', path: 'Big.sol' },
        );
      });

      it('should find the variation with DEL in the NatSpec (0.8.26)', async () => {
        await expectCrlfVariationFound(
          VERSIONS['0.8.26'],
          {
            'Del.sol':
              'pragma solidity >=0.5.0;\ncontract Del {\n  /// @notice a\x7fb\n  function f() external pure returns (uint256) { return 1; }\n}\n',
          },
          { name: 'Del', path: 'Del.sol' },
        );
      });

      it('should find the variation with mixed-case method names', async () => {
        await expectCrlfVariationFound(VERSIONS['0.8.4'], permit, permitTarget);
      });

      it('should find the variation with several files and mixed-case paths', async () => {
        await expectCrlfVariationFound(
          VERSIONS['0.8.26'],
          {
            'src/Token.sol':
              'pragma solidity >=0.5.0;\nimport "./interfaces/IToken.sol";\ncontract Token {\n  IToken t;\n  function g() external pure returns (uint256) { return 1; }\n}\n',
            'src/interfaces/IToken.sol':
              'pragma solidity >=0.5.0;\ninterface IToken {\n  function g() external pure returns (uint256);\n}\n',
          },
          { name: 'Token', path: 'src/Token.sol' },
        );
      });

      it('should find the variation when two files have the same content', async () => {
        const library =
          'pragma solidity >=0.5.0;\nlibrary L {\n  function one() internal pure returns (uint256) { return 1; }\n}\n';
        await expectCrlfVariationFound(
          VERSIONS['0.8.4'],
          {
            'Main.sol':
              'pragma solidity >=0.5.0;\nimport {L} from "./A.sol";\nimport {L as L2} from "./B.sol";\ncontract Main {\n  function f() external pure returns (uint256) { return L.one() + L2.one(); }\n}\n',
            'A.sol': library,
            'B.sol': library,
          },
          { name: 'Main', path: 'Main.sol' },
        );
      });

      for (const version of [VERSIONS['0.8.4'], VERSIONS['0.8.26']]) {
        it(`should find the variation with the source content in the metadata (${version})`, async () => {
          await expectCrlfVariationFound(
            version,
            {
              'N.sol':
                'pragma solidity >=0.5.0;\n/* tab\there "quote" back\\slash \x0c \x1b \x01 café \u{1F600} \x7f */\ncontract N {\n  function f() external pure returns (uint256) { return 1; }\n}\n',
            },
            { name: 'N', path: 'N.sol' },
            true,
          );
        });
      }

      // Callers that do not have the compiler's text get a rebuilt text
      it('should find the variation without the metadata text', async () => {
        for (const [sources, target] of [
          [permit, permitTarget],
          [cafe, cafeTarget],
        ] as const) {
          const { found } = await findCrlfVariation(
            VERSIONS['0.8.4'],
            sources,
            target,
            { withMetadataText: false },
          );
          expect(found).to.equal(true);
        }
      });
    });
  });

  describe('assembleContract', () => {
    it('should find sources after generating variations', () => {
      // Create source with different line endings than expected
      const contentWithDifferentEnding = validSourceContent.replace(
        /\n/g,
        '\r\n',
      );
      const sourceHash = keccak256str(validSourceContent); // Hash of the expected content

      // Create metadata that expects the original content hash
      const metadataWithHash = {
        ...validMetadata,
        sources: {
          [validSourcePath]: {
            keccak256: sourceHash,
            urls: [],
          },
        },
      };

      // Provide source with different line endings
      const sourcesWithDifferentEnding = [
        {
          path: validSourcePath,
          content: contentWithDifferentEnding,
        },
      ];

      const contract = new SolidityMetadataContract(
        metadataWithHash,
        sourcesWithDifferentEnding,
      );

      // Initially the source should be missing because the hash doesn't match
      expect(Object.keys(contract.missingSources)).to.be.empty;
      // But after variations are generated, it should be found
      expect(contract.foundSources[validSourcePath]).to.exist;
      expect(contract.metadataPathToProvidedFilePath[validSourcePath]).to.equal(
        validSourcePath,
      );
    });
  });
});
