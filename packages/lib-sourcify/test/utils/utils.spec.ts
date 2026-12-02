import { expect } from 'chai';
import {
  convertLibrariesToMetadataFormat,
  convertLibrariesToStdJsonFormat,
} from '../../src/utils/utils';
import { SolidityMetadataContract } from '../../src/Validation/SolidityMetadataContract';
import type { Metadata } from '@ethereum-sourcify/compilers-types';

describe('utils', function () {
  describe('convertLibrariesToStdJsonFormat', function () {
    const address = '0x7d53f102f4d4aa014db4e10d6deec2009b3cda6b';

    // A failed test must not leave the pollution for the other tests.
    afterEach(function () {
      delete (Object.prototype as any).polluted1;
      delete (Object as any).polluted2;
      delete (Object.prototype as any).polluted3;
      delete (Object.prototype as any)['ghost.sol'];
    });

    it('should convert fully qualified and global library names', function () {
      const libraries = convertLibrariesToStdJsonFormat({
        'contracts/Lib.sol:Lib': address,
        'contracts/Lib.sol:Other': address,
        'a:b.sol:Lib': address,
        Global: address,
      });
      expect(JSON.parse(JSON.stringify(libraries))).to.deep.equal({
        'contracts/Lib.sol': { Lib: address, Other: address },
        'a:b.sol': { Lib: address },
        '': { Global: address },
      });
    });

    it('should return undefined without libraries', function () {
      expect(convertLibrariesToStdJsonFormat(undefined)).to.equal(undefined);
    });

    it('should not pollute Object.prototype', function () {
      const metadataLibraries = JSON.parse(
        `{
          "__proto__:polluted1": "${address}",
          "constructor:polluted2": "${address}",
          "__proto__": "${address}",
          "Lib.sol:__proto__": { "polluted3": true }
        }`,
      );
      const libraries = convertLibrariesToStdJsonFormat(metadataLibraries);

      expect(({} as any).polluted1).to.equal(undefined);
      expect((Object as any).polluted2).to.equal(undefined);
      expect(({} as any).polluted3).to.equal(undefined);
      expect(Object.keys(libraries!)).to.have.members([
        '__proto__',
        'constructor',
        '',
        'Lib.sol',
      ]);
      expect(libraries!['__proto__'].polluted1).to.equal(address);
      expect(Object.keys(libraries!['Lib.sol'])).to.deep.equal(['__proto__']);

      const roundTrip = convertLibrariesToMetadataFormat(libraries);
      expect(Object.keys(roundTrip!)).to.have.members(
        Object.keys(metadataLibraries),
      );
    });

    it('should not let a metadata with a "__proto__" library path affect a later SolidityMetadataContract', function () {
      const createMetadata = (libraries?: Record<string, any>) =>
        ({
          compiler: { version: '0.8.20+commit.a1b79de6' },
          language: 'Solidity',
          settings: {
            compilationTarget: { 'Target.sol': 'Target' },
            libraries,
          },
          sources: {},
        }) as unknown as Metadata;

      new SolidityMetadataContract(
        createMetadata({
          '__proto__:ghost.sol': { keccak256: '0xdeadbeef', urls: [] },
        }),
        [],
      );
      expect(({} as any)['ghost.sol']).to.equal(undefined);

      const benign = new SolidityMetadataContract(createMetadata(), []);
      const missingSources: string[] = [];
      for (const source in benign.missingSources) {
        missingSources.push(source);
      }
      expect(missingSources).to.deep.equal([]);
    });
  });
});
