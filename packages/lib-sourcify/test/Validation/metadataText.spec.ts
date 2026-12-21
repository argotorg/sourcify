import { expect } from 'chai';
import { id as keccak256str } from 'ethers';
import type { MetadataSourceMap } from '@ethereum-sourcify/compilers-types';
import {
  replaceSourceValuesInMetadataText,
  toCompilerJsonString,
} from '../../src/Validation/metadataText';
import { ipfsHash } from '../../src/Validation/hashFunctions/ipfsHash';
import { swarmBzzr0Hash } from '../../src/Validation/hashFunctions/swarmHash';

describe('metadataText', () => {
  describe('toCompilerJsonString', () => {
    const value = 'It’s café \u{1F600} a\x7fb';

    it('should keep non-ASCII characters raw before solc 0.4.24', () => {
      expect(toCompilerJsonString(value, '0.4.23+commit.124ca40d')).to.equal(
        JSON.stringify(value),
      );
    });

    it('should escape non-ASCII characters but not DEL from solc 0.4.24 to 0.8.25', () => {
      const expected = '"It\\u2019s caf\\u00e9 \\ud83d\\ude00 a\x7fb"';
      expect(toCompilerJsonString(value, '0.4.24+commit.e67f0147')).to.equal(
        expected,
      );
      expect(toCompilerJsonString(value, '0.8.25+commit.b61c2a91')).to.equal(
        expected,
      );
    });

    it('should also escape DEL from solc 0.8.26', () => {
      expect(toCompilerJsonString(value, '0.8.26+commit.8a97fa7a')).to.equal(
        '"It\\u2019s caf\\u00e9 \\ud83d\\ude00 a\\u007fb"',
      );
    });

    it('should keep non-ASCII characters raw for Solar', () => {
      expect(
        toCompilerJsonString(value, '0.8.38+commit.e7a91fc7.solar.0.3.0'),
      ).to.equal(JSON.stringify(value));
    });
  });

  describe('replaceSourceValuesInMetadataText', () => {
    const oldContent = 'contract A {}\n';
    const newContent = 'contract A {}\r\n';
    const sources: MetadataSourceMap = {
      'A.sol': {
        keccak256: keccak256str(oldContent),
        urls: [`dweb:/ipfs/${ipfsHash(oldContent)}`],
      },
    } as MetadataSourceMap;
    const text = `{"sources":{"A.sol":{"keccak256":"${keccak256str(oldContent)}","urls":["dweb:/ipfs/${ipfsHash(oldContent)}"]}}}`;

    it('should replace only the values of the source', () => {
      expect(
        replaceSourceValuesInMetadataText(
          text,
          sources,
          [{ path: 'A.sol', content: newContent }],
          JSON.stringify,
        ),
      ).to.equal(
        `{"sources":{"A.sol":{"keccak256":"${keccak256str(newContent)}","urls":["dweb:/ipfs/${ipfsHash(newContent)}"]}}}`,
      );
    });

    it('should not change a new value again when it equals the old value of another file', () => {
      // The new content of A.sol is the old content of B.sol, so the new
      // keccak256 and URL of A.sol are the old ones of B.sol
      const a = 'contract A {}\n';
      const b = 'contract A {}\n\n';
      const twoSources = {
        'A.sol': {
          keccak256: keccak256str(a),
          urls: [`dweb:/ipfs/${ipfsHash(a)}`],
          content: a,
        },
        'B.sol': {
          keccak256: keccak256str(b),
          urls: [`dweb:/ipfs/${ipfsHash(b)}`],
          content: b,
        },
      } as MetadataSourceMap;
      const result = replaceSourceValuesInMetadataText(
        JSON.stringify({ sources: twoSources }),
        twoSources,
        [
          { path: 'A.sol', content: a + '\n' },
          { path: 'B.sol', content: b + '\n' },
        ],
        JSON.stringify,
      );
      expect(JSON.parse(result as string).sources).to.deep.equal({
        'A.sol': {
          keccak256: keccak256str(a + '\n'),
          urls: [`dweb:/ipfs/${ipfsHash(a + '\n')}`],
          content: a + '\n',
        },
        'B.sol': {
          keccak256: keccak256str(b + '\n'),
          urls: [`dweb:/ipfs/${ipfsHash(b + '\n')}`],
          content: b + '\n',
        },
      });
    });

    it('should not change a URL inside another text', () => {
      const url = `dweb:/ipfs/${ipfsHash(oldContent)}`;
      const notice = `{"output":{"userdoc":{"notice":"see \\"${url}\\""}}}`;
      const result = replaceSourceValuesInMetadataText(
        text.slice(0, -1) + ',' + notice.slice(1),
        sources,
        [{ path: 'A.sol', content: newContent }],
        JSON.stringify,
      ) as string;
      expect(JSON.parse(result).output.userdoc.notice).to.equal(`see "${url}"`);
      expect(JSON.parse(result).sources['A.sol'].urls).to.deep.equal([
        `dweb:/ipfs/${ipfsHash(newContent)}`,
      ]);
    });

    it('should return undefined if a value is not in the text', () => {
      expect(
        replaceSourceValuesInMetadataText(
          text.replace(keccak256str(oldContent), '0x00'),
          sources,
          [{ path: 'A.sol', content: newContent }],
          JSON.stringify,
        ),
      ).to.equal(undefined);
    });

    it('should replace a bzzr:// URL with the bzzr0 hash', () => {
      const bzzrSources = {
        'A.sol': {
          keccak256: keccak256str(oldContent),
          urls: [`bzzr://${swarmBzzr0Hash(oldContent).slice(2)}`],
        },
      } as MetadataSourceMap;
      expect(
        replaceSourceValuesInMetadataText(
          `{"sources":{"A.sol":{"keccak256":"${keccak256str(oldContent)}","urls":["bzzr://${swarmBzzr0Hash(oldContent).slice(2)}"]}}}`,
          bzzrSources,
          [{ path: 'A.sol', content: newContent }],
          JSON.stringify,
        ),
      ).to.equal(
        `{"sources":{"A.sol":{"keccak256":"${keccak256str(newContent)}","urls":["bzzr://${swarmBzzr0Hash(newContent).slice(2)}"]}}}`,
      );
    });

    it('should return undefined for a URL of an unknown form', () => {
      const otherSources = {
        'A.sol': {
          keccak256: keccak256str(oldContent),
          urls: ['https://example.com/A.sol'],
        },
      } as MetadataSourceMap;
      expect(
        replaceSourceValuesInMetadataText(
          `{"sources":{"A.sol":{"keccak256":"${keccak256str(oldContent)}","urls":["https://example.com/A.sol"]}}}`,
          otherSources,
          [{ path: 'A.sol', content: newContent }],
          JSON.stringify,
        ),
      ).to.equal(undefined);
    });
  });
});
