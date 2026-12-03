import { expect } from 'chai';
import { AuxdataStyle } from '@ethereum-sourcify/bytecode-utils';
import type { LinkReferences } from '@ethereum-sourcify/compilers-types';
import {
  AuxdataTransformation,
  extractCallProtectionTransformation,
  extractImmutablesTransformation,
  extractLibrariesTransformation,
  isLibraryDeployAddressValid,
} from '../../src/Verification/Transformations';
import { id as keccak256Str } from 'ethers';

describe('Transformations', () => {
  describe('AuxdataTransformation', () => {
    it('should create a valid replace transformation', () => {
      const transformation = AuxdataTransformation('replace', 10, '1');

      expect(transformation).to.deep.equal({
        type: 'replace',
        reason: 'cborAuxdata',
        offset: 10,
        id: '1',
      });
    });

    it('should create a valid replace transformation with explicit length', () => {
      const transformation = AuxdataTransformation('replace', 10, '1', 20);

      expect(transformation).to.deep.equal({
        type: 'replace',
        reason: 'cborAuxdata',
        offset: 10,
        id: '1',
        length: 20,
      });
    });

    it('should create a valid delete transformation', () => {
      const transformation = AuxdataTransformation('delete', 10, undefined, 20);

      expect(transformation).to.deep.equal({
        type: 'delete',
        reason: 'cborAuxdata',
        offset: 10,
        length: 20,
      });
    });

    it('should throw for replace transformation without id', () => {
      expect(() => AuxdataTransformation('replace', 10)).to.throw(
        'Invalid cborAuxdata replace transformation: id must be a non-empty string.',
      );
    });

    it('should throw for delete transformation with id', () => {
      expect(() => AuxdataTransformation('delete', 10, '1', 20)).to.throw(
        'Invalid cborAuxdata delete transformation: id must be undefined.',
      );
    });

    it('should throw for delete transformation without length', () => {
      expect(() => AuxdataTransformation('delete', 10)).to.throw(
        'Invalid cborAuxdata delete transformation: length is required.',
      );
    });
  });

  describe('Vyper immutable transformations', () => {
    const recompiledRuntime = '0x6000a165767970657283000307000b';
    const immutableValue =
      '0x000000000000000000000000216ce6e49e2e713e41383ba4c5d84a0d36189640';
    const onchainRuntime = recompiledRuntime + immutableValue.slice(2);
    const immutableOffset = 15;
    const legacyImmutableReferences = {
      '0': [{ length: 32, start: immutableOffset }],
    };

    it('appends the observed immutable value for legacy Vyper runtimes', () => {
      const result = extractImmutablesTransformation(
        recompiledRuntime,
        onchainRuntime,
        legacyImmutableReferences,
        AuxdataStyle.VYPER_LT_0_3_10,
      );

      expect(result.populatedRecompiledBytecode).to.equal(onchainRuntime);
      expect(result.transformations).to.deep.equal([
        {
          type: 'insert',
          reason: 'immutable',
          offset: immutableOffset,
          id: '0',
        },
      ]);
      expect(result.transformationValues).to.deep.equal({
        immutables: {
          '0': immutableValue,
        },
      });
    });

    it('appends the observed immutable value for Vyper 0.3.10+ runtimes', () => {
      const result = extractImmutablesTransformation(
        recompiledRuntime,
        onchainRuntime,
        legacyImmutableReferences,
        AuxdataStyle.VYPER,
      );

      expect(result.populatedRecompiledBytecode).to.equal(onchainRuntime);
      expect(result.transformations).to.deep.equal([
        {
          type: 'insert',
          reason: 'immutable',
          offset: immutableOffset,
          id: '0',
        },
      ]);
      expect(result.transformationValues).to.deep.equal({
        immutables: {
          '0': immutableValue,
        },
      });
    });

    it('appends a multiword Vyper immutable tail using the derived length', () => {
      const firstImmutableValue = '11'.repeat(32);
      const secondImmutableValue = '22'.repeat(64);
      const multiwordOnchainRuntime =
        recompiledRuntime + firstImmutableValue + secondImmutableValue;
      const multiwordImmutableReferences = {
        '0': [{ length: 96, start: immutableOffset }],
      };

      const result = extractImmutablesTransformation(
        recompiledRuntime,
        multiwordOnchainRuntime,
        multiwordImmutableReferences,
        AuxdataStyle.VYPER_LT_0_3_10,
      );

      expect(result.populatedRecompiledBytecode).to.equal(
        multiwordOnchainRuntime,
      );
      expect(result.transformations).to.deep.equal([
        {
          type: 'insert',
          reason: 'immutable',
          offset: immutableOffset,
          id: '0',
        },
      ]);
      expect(result.transformationValues).to.deep.equal({
        immutables: {
          '0': `0x${firstImmutableValue}${secondImmutableValue}`,
        },
      });
    });

    it('throws when the onchain bytecode lacks the inferred Vyper immutable tail', () => {
      expect(() =>
        extractImmutablesTransformation(
          recompiledRuntime,
          recompiledRuntime,
          legacyImmutableReferences,
          AuxdataStyle.VYPER_LT_0_3_10,
        ),
      ).to.throw('Vyper immutable length mismatch');
    });

    it('does not reconstruct an oversized onchain runtime', () => {
      // The immutable tail is appended, but the populated bytecode does not
      // equal the longer onchain runtime, so the matchBytecodes comparison
      // rejects it (no false match).
      const onchainRuntimeWithOversizedTail = onchainRuntime + '00'.repeat(32);

      const result = extractImmutablesTransformation(
        recompiledRuntime,
        onchainRuntimeWithOversizedTail,
        legacyImmutableReferences,
        AuxdataStyle.VYPER_LT_0_3_10,
      );

      expect(result.populatedRecompiledBytecode).to.not.equal(
        onchainRuntimeWithOversizedTail,
      );
    });

    it('does not reconstruct a runtime whose prefix differs', () => {
      // The immutable tail is appended, but since the runtime prefix differs the
      // populated bytecode does not equal the onchain runtime, so matchBytecodes
      // rejects it (no false match).
      const onchainRuntimeWithPrefixDifference =
        '0x6100' + recompiledRuntime.slice(6) + immutableValue.slice(2);

      const result = extractImmutablesTransformation(
        recompiledRuntime,
        onchainRuntimeWithPrefixDifference,
        legacyImmutableReferences,
        AuxdataStyle.VYPER_LT_0_3_10,
      );

      expect(result.populatedRecompiledBytecode).to.not.equal(
        onchainRuntimeWithPrefixDifference,
      );
    });

    [
      AuxdataStyle.VYPER_LT_0_3_4,
      AuxdataStyle.VYPER_LT_0_3_5,
      AuxdataStyle.VYPER_LT_0_3_10,
      AuxdataStyle.VYPER,
    ].forEach((auxdataStyle) => {
      it(`validates and appends a Vyper immutable for ${auxdataStyle}`, () => {
        const result = extractImmutablesTransformation(
          recompiledRuntime,
          onchainRuntime,
          legacyImmutableReferences,
          auxdataStyle,
        );

        expect(result.populatedRecompiledBytecode).to.equal(onchainRuntime);
        expect(result.transformations).to.have.length(1);
      });
    });

    it('keeps Solidity immutable replacement behavior unchanged', () => {
      const solidityRecompiledRuntime =
        '0x6000' + '00'.repeat(32) + 'a165627a7a72305820';
      const solidityOnchainRuntime =
        '0x6000' + immutableValue.slice(2) + 'a165627a7a72305820';
      const solidityImmutableReferences = {
        '1': [{ length: 32, start: 2 }],
      };

      const result = extractImmutablesTransformation(
        solidityRecompiledRuntime,
        solidityOnchainRuntime,
        solidityImmutableReferences,
        AuxdataStyle.SOLIDITY,
      );

      expect(result.populatedRecompiledBytecode).to.equal(
        solidityOnchainRuntime,
      );
    });
  });

  describe('extractLibrariesTransformation', () => {
    const ADDRESS = '1111111111111111111111111111111111111111';
    const linkReferences: LinkReferences = {
      'libraries/Lib.sol': { Lib: [{ start: 1, length: 20 }] },
    };
    const real = '0x73' + ADDRESS;
    const expectedResult = {
      populatedRecompiledBytecode: real,
      libraryMap: { ['__Lib___________________________________']: ADDRESS },
      transformations: [
        {
          type: 'replace',
          reason: 'library',
          offset: 1,
          id: 'libraries/Lib.sol:Lib',
        },
      ],
      transformationValues: {
        libraries: { 'libraries/Lib.sol:Lib': '0x' + ADDRESS },
      },
      inconsistentLibraries: undefined,
    };

    it('accepts the bare-name placeholder for solc < 0.4.9', () => {
      const template = '0x73' + '__Lib___________________________________';
      expect(
        extractLibrariesTransformation(
          template,
          real,
          linkReferences,
          '0.1.6+commit.d41f8b7c',
        ),
      ).to.deep.equal(expectedResult);
    });

    it('rejects the bare-name placeholder for solc >= 0.4.9', () => {
      const template = '0x73' + '__Lib___________________________________';
      expect(() =>
        extractLibrariesTransformation(
          template,
          real,
          linkReferences,
          '0.4.9+commit.364da425',
        ),
      ).to.throw('Library placeholder mismatch');
      expect(() =>
        extractLibrariesTransformation(template, real, linkReferences),
      ).to.throw('Library placeholder mismatch');
    });

    it('accepts the file:Lib placeholder for solc 0.4.9', () => {
      const template = '0x73' + '__libraries/Lib.sol:Lib_________________';
      const result = extractLibrariesTransformation(
        template,
        real,
        linkReferences,
        '0.4.9+commit.364da425',
      );
      expect(result.transformations).to.deep.equal(
        expectedResult.transformations,
      );
      expect(result.populatedRecompiledBytecode).to.equal(real);
    });

    it('does not throw for a compiler version that is not valid semver', () => {
      expect(
        extractLibrariesTransformation(
          real,
          real,
          {},
          '0.4.1b1+commit.039d3692',
        ),
      ).to.deep.equal({
        populatedRecompiledBytecode: real,
        libraryMap: {},
        transformations: [],
        transformationValues: {},
        inconsistentLibraries: undefined,
      });
    });
  });
});

const ADDRESS_A = '1111111111111111111111111111111111111111';
const ADDRESS_B = '2222222222222222222222222222222222222222';
const ZERO_ADDRESS = '00'.repeat(20);

describe('extractCallProtectionTransformation', () => {
  const tail = '60806040';
  const guardTemplate = `0x73${ZERO_ADDRESS}3014${tail}`;
  const guardOnchain = `0x73${ADDRESS_A}3014${tail}`;

  it('replaces the library guard address for Solidity', () => {
    const result = extractCallProtectionTransformation(
      guardTemplate,
      guardOnchain,
      'Solidity',
      '0x' + ADDRESS_A,
    );
    expect(result.populatedRecompiledBytecode).to.equal(guardOnchain);
    expect(result.transformations).to.deep.equal([
      { type: 'replace', reason: 'callProtection', offset: 1 },
    ]);
    expect(result.transformationValues).to.deep.equal({
      callProtection: '0x' + ADDRESS_A,
    });
  });

  it('does not touch a leading PUSH20 in Yul', () => {
    const result = extractCallProtectionTransformation(
      guardTemplate,
      guardOnchain,
      'Yul',
      '0x' + ADDRESS_A,
    );
    expect(result.populatedRecompiledBytecode).to.equal(guardTemplate);
    expect(result.transformations).to.be.empty;
    expect(result.transformationValues).to.deep.equal({});
  });

  it('does not touch a PUSH20 that is not followed by ADDRESS EQ', () => {
    // PUSH20 <addr> BALANCE: the operand is used as data
    const template = `0x73${ZERO_ADDRESS}3150`;
    const onchain = `0x73${ADDRESS_A}3150`;
    const result = extractCallProtectionTransformation(
      template,
      onchain,
      'Solidity',
      '0x' + ADDRESS_A,
    );
    expect(result.populatedRecompiledBytecode).to.equal(template);
    expect(result.transformations).to.be.empty;
  });

  it('does not apply the call protection transformation when the onchain code does not start with PUSH20', () => {
    const onchain = `0x${'5b'.repeat(21)}3014${tail}`;
    const result = extractCallProtectionTransformation(
      guardTemplate,
      onchain,
      'Solidity',
      '0x' + ADDRESS_A,
    );
    expect(result.populatedRecompiledBytecode).to.equal(guardTemplate);
    expect(result.transformations).to.be.empty;
    expect(result.transformationValues).to.deep.equal({});
  });

  it('does not apply the call protection transformation when the onchain operand is not the contract address', () => {
    const onchain = `0x73${ADDRESS_B}3014${tail}`;
    const result = extractCallProtectionTransformation(
      guardTemplate,
      onchain,
      'Solidity',
      '0x' + ADDRESS_A,
    );
    expect(result.populatedRecompiledBytecode).to.equal(guardTemplate);
    expect(result.transformations).to.be.empty;
    expect(result.transformationValues).to.deep.equal({});
  });

  it('applies the call protection transformation regardless of the letter case of the address', () => {
    const checksummedAddress = '0x1F98431c8aD98523631AE4a59f267346ea31F984';
    const lowerCaseAddress = checksummedAddress.slice(2).toLowerCase();
    const onchain = `0x73${lowerCaseAddress.toUpperCase()}3014${tail}`;
    const result = extractCallProtectionTransformation(
      guardTemplate,
      onchain,
      'Solidity',
      checksummedAddress,
    );
    expect(result.populatedRecompiledBytecode).to.equal(onchain);
    expect(result.transformations).to.deep.equal([
      { type: 'replace', reason: 'callProtection', offset: 1 },
    ]);
    expect(result.transformationValues.callProtection?.toLowerCase()).to.equal(
      '0x' + lowerCaseAddress,
    );
  });

  it('applies the call protection transformation when the address has no 0x prefix', () => {
    const result = extractCallProtectionTransformation(
      guardTemplate,
      guardOnchain,
      'Solidity',
      ADDRESS_A,
    );
    expect(result.populatedRecompiledBytecode).to.equal(guardOnchain);
    expect(result.transformations).to.deep.equal([
      { type: 'replace', reason: 'callProtection', offset: 1 },
    ]);
    expect(result.transformationValues).to.deep.equal({
      callProtection: '0x' + ADDRESS_A,
    });
  });

  it('does not apply the call protection transformation when the address is malformed', () => {
    const shortOnchain = '0x73';
    for (const address of ['', '0x', '0x' + '11'.repeat(19)]) {
      for (const onchain of [guardOnchain, shortOnchain]) {
        const result = extractCallProtectionTransformation(
          guardTemplate,
          onchain,
          'Solidity',
          address,
        );
        expect(result.populatedRecompiledBytecode).to.equal(guardTemplate);
        expect(result.transformations).to.be.empty;
        expect(result.transformationValues).to.deep.equal({});
      }
    }
  });

  it('does not apply the call protection transformation when the onchain code is shorter than 21 bytes', () => {
    const result = extractCallProtectionTransformation(
      guardTemplate,
      `0x73${ADDRESS_A.slice(0, 38)}`,
      'Solidity',
      '0x' + ADDRESS_A,
    );
    expect(result.populatedRecompiledBytecode).to.equal(guardTemplate);
    expect(result.transformations).to.be.empty;
    expect(result.transformationValues).to.deep.equal({});
  });

  it('does not apply the call protection transformation when the onchain operand is the zero placeholder', () => {
    const result = extractCallProtectionTransformation(
      guardTemplate,
      guardTemplate,
      'Solidity',
      '0x' + ADDRESS_A,
    );
    expect(result.populatedRecompiledBytecode).to.equal(guardTemplate);
    expect(result.transformations).to.be.empty;
    expect(result.transformationValues).to.deep.equal({});
  });
});

describe('extractLibrariesTransformation', () => {
  const fqn = 'Lib.sol:MathLib';
  const placeholder = '__$' + keccak256Str(fqn).slice(2).slice(0, 34) + '$__';
  // 0x | 6080 | <placeholder> | aa | <placeholder> | 00
  const template = `0x6080${placeholder}aa${placeholder}00`;
  const linkReferences = {
    'Lib.sol': {
      MathLib: [
        { start: 2, length: 20 },
        { start: 23, length: 20 },
      ],
    },
  } as unknown as LinkReferences;

  it('accepts the same address at every link reference', () => {
    const onchain = `0x6080${ADDRESS_A}aa${ADDRESS_A}00`;
    const result = extractLibrariesTransformation(
      template,
      onchain,
      linkReferences,
    );
    expect(result.inconsistentLibraries).to.be.undefined;
    expect(result.populatedRecompiledBytecode).to.equal(onchain);
    expect(result.transformationValues.libraries).to.deep.equal({
      [fqn]: '0x' + ADDRESS_A,
    });
    expect(result.transformations).to.have.lengthOf(2);
  });

  it('reports a library linked to different addresses', () => {
    const onchain = `0x6080${ADDRESS_A}aa${ADDRESS_B}00`;
    const result = extractLibrariesTransformation(
      template,
      onchain,
      linkReferences,
    );
    expect(result.inconsistentLibraries).to.deep.equal({
      [fqn]: ['0x' + ADDRESS_A, '0x' + ADDRESS_B],
    });
  });
});

describe('extractImmutablesTransformation', () => {
  const VALUE_A = '00'.repeat(12) + ADDRESS_A;
  const VALUE_B = '00'.repeat(12) + ADDRESS_B;
  const placeholder = '00'.repeat(32);
  // 0x | 6080 | <immutable> | aa | <immutable> | 00
  const template = `0x6080${placeholder}aa${placeholder}00`;
  const immutableReferences = {
    '7': [
      { start: 2, length: 32 },
      { start: 35, length: 32 },
    ],
  };

  it('accepts the same value at every reference', () => {
    const onchain = `0x6080${VALUE_A}aa${VALUE_A}00`;
    const result = extractImmutablesTransformation(
      template,
      onchain,
      immutableReferences,
      AuxdataStyle.SOLIDITY,
    );
    expect(result.inconsistentImmutables).to.be.undefined;
    expect(result.populatedRecompiledBytecode).to.equal(onchain);
    expect(result.transformationValues.immutables).to.deep.equal({
      '7': '0x' + VALUE_A,
    });
    expect(result.transformations).to.have.lengthOf(2);
  });

  it('reports an immutable with different values', () => {
    const onchain = `0x6080${VALUE_A}aa${VALUE_B}00`;
    const result = extractImmutablesTransformation(
      template,
      onchain,
      immutableReferences,
      AuxdataStyle.SOLIDITY,
    );
    expect(result.inconsistentImmutables).to.deep.equal({
      '7': ['0x' + VALUE_A, '0x' + VALUE_B],
    });
  });

  it('handles immutable names that are members of Object.prototype', () => {
    // A Yul contract selects the names of its immutables
    for (const name of ['toString', 'constructor', '__proto__']) {
      const references = {
        [name]: immutableReferences['7'],
      };
      expect(
        extractImmutablesTransformation(
          template,
          `0x6080${VALUE_A}aa${VALUE_A}00`,
          references,
          AuxdataStyle.SOLIDITY,
        ).inconsistentImmutables,
        name,
      ).to.be.undefined;
      expect(
        extractImmutablesTransformation(
          template,
          `0x6080${VALUE_A}aa${VALUE_B}00`,
          references,
          AuxdataStyle.SOLIDITY,
        ).inconsistentImmutables?.[name],
        name,
      ).to.deep.equal(['0x' + VALUE_A, '0x' + VALUE_B]);
    }
  });
});

describe('isLibraryDeployAddressValid', () => {
  const pad = (address: string, length: number) =>
    address.padStart(length * 2, '0');
  // 0x | 6080 | <immutable> | 00
  const onchain = (value: string) => `0x6080${value}00`;
  const references = (length: number) => ({
    library_deploy_address: [{ start: 2, length }],
  });

  it('accepts the contract address', () => {
    for (const length of [32, 20]) {
      expect(
        isLibraryDeployAddressValid(
          onchain(pad(ADDRESS_A, length)),
          references(length),
          'Solidity',
          '0x' + ADDRESS_A,
        ),
        `length ${length}`,
      ).to.be.true;
    }
  });

  it('accepts the contract address regardless of the letter case', () => {
    expect(
      isLibraryDeployAddressValid(
        onchain(pad('ABCDEF' + ADDRESS_A.slice(6), 32)),
        references(32),
        'Solidity',
        '0xabcdef' + ADDRESS_A.slice(6),
      ),
    ).to.be.true;
  });

  it('accepts the zero placeholder of the compiler output', () => {
    expect(
      isLibraryDeployAddressValid(
        onchain('00'.repeat(32)),
        references(32),
        'Solidity',
        '0x' + ADDRESS_A,
      ),
    ).to.be.true;
  });

  it('refuses another address', () => {
    for (const length of [32, 20]) {
      expect(
        isLibraryDeployAddressValid(
          onchain(pad(ADDRESS_B, length)),
          references(length),
          'Solidity',
          '0x' + ADDRESS_A,
        ),
        `length ${length}`,
      ).to.be.false;
    }
  });

  it('refuses a value with non-zero padding', () => {
    expect(
      isLibraryDeployAddressValid(
        onchain('01' + pad(ADDRESS_A, 31)),
        references(32),
        'Solidity',
        '0x' + ADDRESS_A,
      ),
    ).to.be.false;
  });

  it('refuses when one of the references has another address', () => {
    expect(
      isLibraryDeployAddressValid(
        `0x6080${pad(ADDRESS_A, 32)}aa${pad(ADDRESS_B, 32)}00`,
        {
          library_deploy_address: [
            { start: 2, length: 32 },
            { start: 35, length: 32 },
          ],
        },
        'Solidity',
        '0x' + ADDRESS_A,
      ),
    ).to.be.false;
  });

  it('refuses a reference past the end of the onchain code', () => {
    expect(
      isLibraryDeployAddressValid(
        '0x6080',
        references(32),
        'Solidity',
        '0x' + ADDRESS_A,
      ),
    ).to.be.false;
  });

  it('does not check other immutables and other languages', () => {
    expect(
      isLibraryDeployAddressValid(
        onchain(pad(ADDRESS_B, 32)),
        { '7': [{ start: 2, length: 32 }] },
        'Solidity',
        '0x' + ADDRESS_A,
      ),
    ).to.be.true;
    expect(
      isLibraryDeployAddressValid(
        onchain(pad(ADDRESS_B, 32)),
        references(32),
        'Yul',
        '0x' + ADDRESS_A,
      ),
    ).to.be.true;
  });
});
