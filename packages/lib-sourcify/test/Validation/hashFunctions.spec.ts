import { describe, it } from 'mocha';
import { expect } from 'chai';
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { ipfsHash } from '../../src/Validation/hashFunctions/ipfsHash';
import {
  swarmBzzr0Hash,
  swarmBzzr1Hash,
} from '../../src/Validation/hashFunctions/swarmHash';
import { SolidityCompilation } from '../../src/Compilation/SolidityCompilation';
import { AuxdataStyle, decode } from '@ethereum-sourcify/bytecode-utils';
import { solc } from '../utils';

// Reference values come from the Solidity compiler tests:
// https://github.com/argotorg/solidity/blob/develop/test/libsolutil/IpfsHash.cpp
// https://github.com/argotorg/solidity/blob/develop/test/libsolutil/SwarmHash.cpp
const IPFS_EMPTY_CID = 'QmbFMke1KXqnYyBBWxB74N4c5SBnJMVAiMNRcGu6x1AwQH';
const IPFS_HELLO_WORLD_CID = 'Qmf412jQZiuVUtdgnB36FXFX7xg5V6KEbSJ4dpQuhkLyfD';
const BZZR0_EMPTY_HASH =
  '0x011b4d03dd8c01f1049143cf9c4c817e4b167f1d1b83e5c6f0f10d89ba1e7bce';
// solc returns 32 zero bytes for empty input. This differs from the
// Swarm BMT address of an empty chunk.
const BZZR1_EMPTY_HASH = '0'.repeat(64);

const IPFS_HASH_MODULE = path.join(
  __dirname,
  '../../src/Validation/hashFunctions/ipfsHash',
);
const CHILD_PROCESS_TIMEOUT_MS = 10_000;

// A hang in ipfsHash is a synchronous loop that blocks the event loop.
// A mocha timeout cannot stop it, so the hash runs in a child process.
function ipfsHashInChildProcess(input: string): string {
  const script = `
    const { ipfsHash } = require(${JSON.stringify(IPFS_HASH_MODULE)});
    process.stdout.write(ipfsHash(${JSON.stringify(input)}));
  `;
  const result = spawnSync(
    process.execPath,
    ['-r', 'ts-node/register', '-e', script],
    {
      cwd: path.join(__dirname, '../..'),
      encoding: 'utf8',
      env: { ...process.env, TS_NODE_TRANSPILE_ONLY: 'true' },
      timeout: CHILD_PROCESS_TIMEOUT_MS,
    },
  );
  if (result.error) {
    throw new Error(
      `ipfsHash(${JSON.stringify(input)}) did not return within ${CHILD_PROCESS_TIMEOUT_MS} ms: ${result.error.message}`,
    );
  }
  if (result.status !== 0) {
    throw new Error(
      `ipfsHash(${JSON.stringify(input)}) failed: ${result.stderr}`,
    );
  }
  return result.stdout;
}

describe('hashFunctions', () => {
  describe('ipfsHash', () => {
    it('should hash non-empty content', () => {
      expect(ipfsHash('hello world')).to.equal(IPFS_HELLO_WORLD_CID);
    });

    it('should hash empty content', () => {
      expect(ipfsHashInChildProcess('')).to.equal(IPFS_EMPTY_CID);
    });

    it('should hash whitespace-only content after trimEnd', () => {
      expect(ipfsHashInChildProcess('\n'.trimEnd())).to.equal(IPFS_EMPTY_CID);
    });
  });

  describe('swarmBzzr0Hash', () => {
    it('should hash empty content', () => {
      expect(swarmBzzr0Hash('')).to.equal(BZZR0_EMPTY_HASH);
    });

    // Reference values from test_zeros in the Solidity compiler tests (see
    // the link above). They cover the 4096-byte chunk boundaries.
    const zeroVectors: [number, string][] = [
      [
        0x1000 - 1,
        '32f0faabc4265ac238cd945087133ce3d7e9bb2e536053a812b5373c54043adb',
      ],
      [
        0x1000,
        '411dd45de7246e94589ff5888362c41e85bd3e582a92d0fda8f0e90b76439bec',
      ],
      [
        0x1000 + 1,
        '69754a0098432bbc2e84fe1205276870748a61a065ab6ef44d6a2e7b13ce044d',
      ],
      [
        0x2000 - 1,
        '69ad3c581043404f775ffa8d6f1b25ad4a9ee812971190e90209c0966116a321',
      ],
      [
        0x2000,
        'f00222373ff82d0a178dc6271c78953e9c88f74130a52d401f5ec51475f63c43',
      ],
      [
        0x2000 + 1,
        '86d6773e79e02fd8145ee1aedba89ace0c15f2566db1249654000039a9a134bf',
      ],
      [
        0x80000,
        'cc0854fe2c6b98e920d5c14b1a88e6d4223e55b8f78883f60939aa2485e361bf',
      ],
      [
        0x80020,
        'ee9ffca246e70d3704740ba4df450fa6988d14a1c2439c7e734c7a77a4eb6fd3',
      ],
      [
        0x800020,
        '78b90b20c90559fb904535181a7c28929ea2f30a2329dbc25232de579709f12f',
      ],
      [
        2095104,
        'a9958184589fc11b4027a4c233e777ebe2e99c66f96b74aef2a0638a94dd5439',
      ],
    ];
    for (const [length, expected] of zeroVectors) {
      it(`should hash ${length} zero bytes as solc does`, () => {
        expect(swarmBzzr0Hash('\0'.repeat(length))).to.equal(`0x${expected}`);
      });
    }

    for (const [name, content] of [
      [
        'a small contract',
        'pragma solidity >=0.4.0;\ncontract A {\n  function f() public pure returns (uint256) { return 1; }\n}\n',
      ],
      [
        'a source and metadata larger than 4096 bytes',
        'pragma solidity >=0.4.0;\n// ' +
          'x'.repeat(5000) +
          '\ncontract A {\n  /// @notice ' +
          'y'.repeat(4500) +
          '\n  function f() public pure returns (uint256) { return 1; }\n}\n',
      ],
    ]) {
      it(`should match the hashes that solc 0.4.26 wrote for ${name}`, async () => {
        const compilation = new SolidityCompilation(
          solc,
          '0.4.26+commit.4563c3fc',
          {
            language: 'Solidity',
            sources: { 'A.sol': { content } },
            settings: {
              optimizer: { enabled: false, runs: 200 },
              outputSelection: {},
            },
          },
          { name: 'A', path: 'A.sol' },
        );
        await compilation.compile();
        const metadataText = compilation.metadataText as string;
        // The metadata hash in the bytecode
        expect(
          decode(compilation.runtimeBytecode, AuxdataStyle.SOLIDITY).bzzr0,
        ).to.equal(swarmBzzr0Hash(metadataText));
        // The source URL in the metadata
        expect(JSON.parse(metadataText).sources['A.sol'].urls).to.deep.equal([
          `bzzr://${swarmBzzr0Hash(content).slice(2)}`,
        ]);
      });
    }
  });

  describe('swarmBzzr1Hash', () => {
    it('should hash empty content', () => {
      expect(swarmBzzr1Hash('')).to.equal(BZZR1_EMPTY_HASH);
    });

    it('should match the bzz-raw url that solc wrote into the metadata', () => {
      const dir = path.join(__dirname, '..', 'sources', 'Storage');
      const source = fs.readFileSync(
        path.join(dir, 'sources', 'Storage.sol'),
        'utf8',
      );
      const metadata = JSON.parse(
        fs.readFileSync(path.join(dir, 'metadata.json'), 'utf8'),
      );
      const bzzrUrl =
        metadata.sources['project:/contracts/Storage.sol'].urls[0];
      expect(bzzrUrl).to.equal(`bzz-raw://${swarmBzzr1Hash(source)}`);
    });

    // Reference values generated with @fairdatasociety/bmt-js 2.1.0
    const vectors: [string, string, string][] = [
      [
        'input smaller than one segment',
        'hello world',
        '92672a471f4419b255d7cb0cf313474a6f5856fb347c5ece85fb706d644b630f',
      ],
      [
        'exactly one chunk',
        'a'.repeat(4096),
        'e3b049dc6984e0f87dd32fd738dc42281044ffb1baf276ada67432b89e949c05',
      ],
      [
        'two chunks',
        'a'.repeat(4097),
        '04efeceb19c8ead5ba11a312dc5065e78a6e10a7e74a1a93682fc3555ed45ddf',
      ],
      [
        '129 chunks (carrier chunk)',
        'b'.repeat(4096 * 128 + 1),
        'b75df8f5f0896fb526aa369867cad8cc3355dee69291184cbe6e0ec351879edb',
      ],
      [
        '130 chunks',
        'c'.repeat(4096 * 129 + 5),
        'e377fae93af3f21e97e98d76a2fd8271eeeb0081937ca704ed26fbbc83d49e51',
      ],
    ];

    for (const [name, input, expected] of vectors) {
      it(`should hash ${name}`, () => {
        expect(swarmBzzr1Hash(input)).to.equal(expected);
      });
    }
  });
});
