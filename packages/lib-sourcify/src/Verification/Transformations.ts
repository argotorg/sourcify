import { AuxdataStyle, isCborEncoded } from '@ethereum-sourcify/bytecode-utils';
import { isSlangVersion } from '@ethereum-sourcify/compilers-types';
import type {
  ImmutableReferences,
  LinkReferences,
} from '@ethereum-sourcify/compilers-types';
import type {
  CompilationLanguage,
  CompiledContractCborAuxdata,
  StringMap,
} from '../Compilation/CompilationTypes';
import type { InterfaceAbi } from 'ethers';
import { AbiCoder, id as keccak256Str, Interface } from 'ethers';
import semver from 'semver';
import { logError } from '../logger';

const abiCoder = AbiCoder.defaultAbiCoder();

export type Transformation = {
  type: 'insert' | 'replace' | 'delete';
  reason:
    | 'constructorArguments'
    | 'library'
    | 'immutable'
    | 'cborAuxdata'
    | 'callProtection';
  offset: number;
  id?: string;
  length?: number;
};

// Call protection is always at the start of the runtime bytecode
export const CallProtectionTransformation = (): Transformation => ({
  type: 'replace',
  reason: 'callProtection',
  offset: 1, // 1 byte is always the PUSH20 opcode 0x73
});

// TransformationValues only has one ConstructorTransformatino so no id field is needed
export const ConstructorTransformation = (offset: number): Transformation => ({
  type: 'insert',
  reason: 'constructorArguments',
  offset,
});

export const AuxdataTransformation = (
  transformationType: 'replace' | 'delete',
  offset: number,
  id?: string,
  length?: number,
): Transformation => {
  if (transformationType === 'replace') {
    if (id === undefined || id.trim().length === 0) {
      throw new Error(
        'Invalid cborAuxdata replace transformation: id must be a non-empty string.',
      );
    }
    if (length !== undefined && length <= 0) {
      throw new Error(
        'Invalid cborAuxdata replace transformation: if length is specified, it must be a positive integer.',
      );
    }
  } else {
    if (id !== undefined) {
      throw new Error(
        'Invalid cborAuxdata delete transformation: id must be undefined.',
      );
    }
    if (length === undefined) {
      throw new Error(
        'Invalid cborAuxdata delete transformation: length is required.',
      );
    }
  }

  return {
    type: transformationType,
    reason: 'cborAuxdata',
    offset,
    // Add id or length only if defined
    ...(id !== undefined ? { id } : {}),
    ...(length !== undefined ? { length } : {}),
  };
};

export const LibraryTransformation = (
  offset: number,
  id: string,
): Transformation => ({
  type: 'replace',
  reason: 'library',
  offset,
  id,
});

export const ImmutablesTransformation = (
  offset: number,
  id: string,
  type: 'replace' | 'insert',
): Transformation => ({
  type,
  reason: 'immutable',
  offset,
  id,
});

export interface TransformationValues {
  constructorArguments?: string;
  callProtection?: string;
  libraries?: {
    [id: string]: string;
  };
  immutables?: {
    [id: string]: string;
  };
  cborAuxdata?: {
    [id: string]: string;
  };
}

function isVyperImmutableAuxdataStyle(auxdataStyle: AuxdataStyle): boolean {
  return (
    auxdataStyle === AuxdataStyle.VYPER ||
    auxdataStyle === AuxdataStyle.VYPER_LT_0_3_10 ||
    auxdataStyle === AuxdataStyle.VYPER_LT_0_3_5 ||
    auxdataStyle === AuxdataStyle.VYPER_LT_0_3_4
  );
}

const push20CodeOp = '73';
const addressOp = '30';
const eqOp = '14';
const callProtection = `0x${push20CodeOp}${'00'.repeat(20)}`;
// Compiled Solidity libraries start with this guard: PUSH20 <zero address> ADDRESS EQ.
export const CALL_PROTECTION_GUARD = `${callProtection}${addressOp}${eqOp}`;

// returns the full bytecode with the call protection replaced with the real address
// Only Solidity libraries have the `PUSH20 <address> ADDRESS EQ` guard; a leading PUSH20 elsewhere (e.g. Yul) is data.
// The onchain code must start with PUSH20 and the contract address. Otherwise, the function changes nothing.
export function extractCallProtectionTransformation(
  populatedRecompiledBytecode: string,
  onchainRuntimeBytecode: string,
  language: CompilationLanguage,
  address: string,
) {
  const transformations: Transformation[] = [];
  const transformationValues: TransformationValues = {};
  const template = populatedRecompiledBytecode;
  const real = onchainRuntimeBytecode;

  const addressHex = address.toLowerCase().replace(/^0x/, '');
  const expectedPrefix = `0x${push20CodeOp}${addressHex}`;

  if (
    language === 'Solidity' &&
    template.startsWith(CALL_PROTECTION_GUARD) &&
    /^[0-9a-f]{40}$/.test(addressHex) &&
    real.slice(0, callProtection.length).toLowerCase() === expectedPrefix
  ) {
    const replacedCallProtection = real.slice(0, 0 + callProtection.length);
    const callProtectionAddress = replacedCallProtection.slice(4); // remove 0x73
    transformations.push(CallProtectionTransformation());
    transformationValues.callProtection = '0x' + callProtectionAddress;

    return {
      populatedRecompiledBytecode:
        replacedCallProtection + template.substring(callProtection.length),
      transformations,
      transformationValues,
    };
  }
  return {
    populatedRecompiledBytecode: template,
    transformations,
    transformationValues,
  };
}

// Solidity libraries compiled via IR keep the call protection address in this immutable.
export const LIBRARY_DEPLOY_ADDRESS_IMMUTABLE = 'library_deploy_address';

// Returns false when a reference of the library call protection immutable has a wrong onchain value.
// The value must be the contract address, or the zero placeholder of the compiler output.
export function isLibraryDeployAddressValid(
  onchainRuntimeBytecodeWith0x: string,
  immutableReferences: ImmutableReferences,
  language: CompilationLanguage,
  address: string,
): boolean {
  const references = immutableReferences[LIBRARY_DEPLOY_ADDRESS_IMMUTABLE];
  if (language !== 'Solidity' || !references) {
    return true;
  }
  const addressHex = address.toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{40}$/.test(addressHex)) {
    return false;
  }
  const onchainRuntimeBytecode = onchainRuntimeBytecodeWith0x
    .slice(2)
    .toLowerCase();
  return references.every(({ start, length }) => {
    const value = onchainRuntimeBytecode.slice(start * 2, (start + length) * 2);
    return (
      value === addressHex.padStart(length * 2, '0') ||
      value === '00'.repeat(length)
    );
  });
}

/**
 * Replaces the values of the immutable variables in the (onchain) deployed bytecode with zeros, so that the bytecode can be compared with the (offchain) recompiled bytecode.
 * Easier this way because we can simply replace with zeros
 * Example immutableReferences: {"97":[{"length":32,"start":137}],"99":[{"length":32,"start":421}]} where 97 and 99 are the AST ids
 */
export function extractImmutablesTransformation(
  populatedRecompiledBytecodeWith0x: string,
  onchainRuntimeBytecodeWith0x: string,
  immutableReferences: ImmutableReferences,
  auxdataStyle: AuxdataStyle,
) {
  const transformations: Transformation[] = [];
  const transformationValues: TransformationValues = {};
  // Remove "0x" from the beginning of both bytecodes.
  const onchainRuntimeBytecode = onchainRuntimeBytecodeWith0x.slice(2);
  let populatedRecompiledBytecode = populatedRecompiledBytecodeWith0x.slice(2);

  // An immutable with different values at different references is reported and refused
  // The keys can come from user input (Yul). Objects without a prototype keep keys such as "toString" safe.
  const inconsistentImmutables: { [astId: string]: string[] } =
    Object.create(null);
  const seenValues: { [astId: string]: string } = Object.create(null);

  const immutableReferenceEntries: Array<{
    astId: string;
    reference: { length: number; start: number };
  }> = [];

  for (const [astId, references] of Object.entries(immutableReferences)) {
    for (const reference of references) {
      immutableReferenceEntries.push({ astId, reference });
    }
  }

  immutableReferenceEntries.sort(
    (a, b) => a.reference.start - b.reference.start,
  );

  immutableReferenceEntries.forEach(({ astId, reference }) => {
    const { start, length } = reference;

    // Extract the immutable value from the onchain bytecode.
    const immutableValue = onchainRuntimeBytecode.slice(
      start * 2,
      start * 2 + length * 2,
    );

    // Safeguard against the IR heuristic: slice() can read past the end of the
    // onchain bytecode and silently return a shorter value, so throw if the
    // extracted immutable isn't the expected length.
    if (
      isVyperImmutableAuxdataStyle(auxdataStyle) &&
      immutableValue.length !== length * 2
    ) {
      throw new Error(
        `Vyper immutable length mismatch: expected ${length} bytes at offset ${start}, got ${immutableValue.length / 2}`,
      );
    }

    const seenValue = seenValues[astId];
    if (seenValue === undefined) {
      seenValues[astId] = immutableValue;
    } else if (seenValue !== immutableValue) {
      const values = (inconsistentImmutables[astId] ??= [`0x${seenValue}`]);
      if (!values.includes(`0x${immutableValue}`)) {
        values.push(`0x${immutableValue}`);
      }
    }

    // Save the transformation
    transformations.push(
      ImmutablesTransformation(
        start,
        astId,
        auxdataStyle === AuxdataStyle.SOLIDITY ? 'replace' : 'insert',
      ),
    );

    // Save the transformation value
    if (transformationValues.immutables === undefined) {
      transformationValues.immutables = {};
    }
    transformationValues.immutables[astId] = `0x${immutableValue}`;

    if (auxdataStyle === AuxdataStyle.SOLIDITY) {
      // Replace the placeholder in the recompiled bytecode with the onchain immutable value.
      populatedRecompiledBytecode =
        populatedRecompiledBytecode.slice(0, start * 2) +
        immutableValue +
        populatedRecompiledBytecode.slice(start * 2 + length * 2);
    } else if (isVyperImmutableAuxdataStyle(auxdataStyle)) {
      // For Vyper, append the immutable tail before auxdata normalization.
      // Any prefix difference remains in populatedRecompiledBytecode and is
      // rejected by the final bytecode comparison.
      populatedRecompiledBytecode =
        populatedRecompiledBytecode + immutableValue;
    }
  });
  return {
    populatedRecompiledBytecode: '0x' + populatedRecompiledBytecode,
    transformations,
    transformationValues,
    inconsistentImmutables:
      Object.keys(inconsistentImmutables).length > 0
        ? inconsistentImmutables
        : undefined,
  };
}

export function extractAbiEncodedConstructorArguments(
  populatedRecompiledBytecode: string,
  onchainCreationBytecode: string,
) {
  if (onchainCreationBytecode.length === populatedRecompiledBytecode.length)
    return undefined;

  return (
    '0x' + onchainCreationBytecode.slice(populatedRecompiledBytecode.length)
  );
}

export function extractConstructorArgumentsTransformation(
  populatedRecompiledBytecode: string,
  onchainCreationBytecode: string,
  abi: InterfaceAbi,
) {
  const transformations: Transformation[] = [];
  const transformationValues: TransformationValues = {};
  const abiEncodedConstructorArguments = extractAbiEncodedConstructorArguments(
    populatedRecompiledBytecode,
    onchainCreationBytecode,
  );
  const constructorAbiParamInputs = new Interface(abi).deploy.inputs;
  if (abiEncodedConstructorArguments) {
    if (!constructorAbiParamInputs) {
      throw new Error(
        `Failed to match with creation bytecode: constructor ABI Inputs are missing`,
      );
    }
    // abiCoder doesn't break if called with a wrong `abiEncodedConstructorArguments`
    // so in order to successfuly check if the constructor arguments actually match
    // we need to re-encode it and compare them
    const decodeResult = abiCoder.decode(
      constructorAbiParamInputs,
      abiEncodedConstructorArguments,
    );
    const encodeResult = abiCoder.encode(
      constructorAbiParamInputs,
      decodeResult,
    );
    if (encodeResult !== abiEncodedConstructorArguments) {
      throw new Error(
        `Failed to match with creation bytecode: constructor arguments ABI decoding failed ${encodeResult} vs ${abiEncodedConstructorArguments}`,
      );
    }

    transformations.push(
      ConstructorTransformation(
        populatedRecompiledBytecode.substring(2).length / 2,
      ),
    );
    transformationValues.constructorArguments = abiEncodedConstructorArguments;
  }
  return {
    populatedRecompiledBytecode: '0x' + populatedRecompiledBytecode,
    transformations,
    transformationValues,
  };
}

/**
 * Before v0.4.9 the placeholder contains only the library name.
 * Only Solidity versions are valid semver, so the version is coerced first.
 */
function hasBareNamePlaceholders(compilerVersion?: string): boolean {
  // A Slang version is not a solc version
  if (compilerVersion && isSlangVersion(compilerVersion)) {
    return false;
  }
  const version = compilerVersion ? semver.coerce(compilerVersion) : null;
  return version !== null && semver.lt(version, '0.4.9');
}

export function extractLibrariesTransformation(
  template: string,
  real: string,
  linkReferences: LinkReferences,
  compilerVersion?: string,
) {
  const transformations: Transformation[] = [];
  const transformationValues: TransformationValues = {};
  const libraryMap: StringMap = {};
  // A library linked to different addresses at different references is reported and refused
  const inconsistentLibraries: { [fqn: string]: string[] } = {};
  const seenAddresses: { [fqn: string]: string } = {};
  for (const file in linkReferences) {
    for (const lib in linkReferences[file]) {
      for (const linkRefObj of linkReferences[file][lib]) {
        const fqn = `${file}:${lib}`; // Fully Qualified (FQ) name

        const { start, length } = linkRefObj;
        const strStart = start * 2 + 2; // Each byte 2 chars and +2 for 0x
        const strLength = length * 2;
        const placeholder = template.slice(strStart, strStart + strLength);

        // slice(2) removes 0x
        const calculatedPlaceholder =
          '__$' + keccak256Str(fqn).slice(2).slice(0, 34) + '$__';
        // Placeholder format was different pre v0.5.0 https://docs.soliditylang.org/en/v0.4.26/contracts.html#libraries
        const trimmedFQN = fqn.slice(0, 36); // in case the fqn is too long
        const calculatedPreV050Placeholder = '__' + trimmedFQN.padEnd(38, '_');
        const calculatedPreV049Placeholder =
          '__' + lib.slice(0, 36).padEnd(38, '_');

        // We support the placeholder to be zeroed out to accept bytecodes coming from the DB
        // (In our database we store bytecodes with the placeholder zeroed out)
        const calculatedZeroedPlaceholder = '0'.repeat(40);

        if (!(
          placeholder === calculatedPlaceholder ||
          placeholder === calculatedPreV050Placeholder ||
          (placeholder === calculatedPreV049Placeholder &&
            hasBareNamePlaceholders(compilerVersion)) ||
          placeholder === calculatedZeroedPlaceholder
        ))
          throw new Error(
            `Library placeholder mismatch: ${placeholder} vs ${calculatedPlaceholder}, ${calculatedPreV050Placeholder} or ${calculatedPreV049Placeholder}`,
          );

        const address = real.slice(strStart, strStart + strLength);
        libraryMap[placeholder] = address;

        if (seenAddresses[fqn] === undefined) {
          seenAddresses[fqn] = address;
        } else if (seenAddresses[fqn] !== address) {
          const addresses = (inconsistentLibraries[fqn] ??= [
            '0x' + seenAddresses[fqn],
          ]);
          if (!addresses.includes('0x' + address)) {
            addresses.push('0x' + address);
          }
        }

        // Replace the specific occurrence of the placeholder
        template =
          template.slice(0, strStart) +
          address +
          template.slice(strStart + strLength);

        transformations.push(LibraryTransformation(start, fqn));

        if (!transformationValues.libraries) {
          transformationValues.libraries = {};
        }
        // Prepend the library addresses with "0x", this is the format for the DB. FS library-map is without "0x"
        transformationValues.libraries[fqn] = '0x' + address;
      }
    }
  }

  return {
    populatedRecompiledBytecode: template,
    libraryMap,
    transformations,
    transformationValues,
    inconsistentLibraries:
      Object.keys(inconsistentLibraries).length > 0
        ? inconsistentLibraries
        : undefined,
  };
}

export function extractAuxdataTransformation(
  recompiledBytecodeWith0x: string,
  onchainBytecodeWith0x: string,
  cborAuxdataPositions: CompiledContractCborAuxdata,
) {
  try {
    const onchainBytecode = onchainBytecodeWith0x.slice(2);
    let populatedRecompiledBytecode = recompiledBytecodeWith0x.slice(2);
    const transformations: Transformation[] = [];
    const transformationValues: TransformationValues = {};
    // Instead of normalizing the onchain bytecode, we use its auxdata values to replace the corresponding sections in the recompiled bytecode.
    // Known limitation with multiple auxdata but different lengths:
    // See https://github.com/verifier-alliance/database-specs/issues/39 (section "Multiple auxdata limitation").
    // If there are multiple auxdatas and their lengths differ between recompiled and onchain bytecode,
    // auxdata offsets shift and the transformation may be incorrect (notably in creation bytecode where runtime offset bytes can also change).
    Object.values(cborAuxdataPositions).forEach((auxdataValues, index) => {
      const recompiledAuxdata = auxdataValues.value.slice(2); // Remove 0x
      const recompiledAuxdataOffset = auxdataValues.offset * 2; // Offset is stored in bytes

      const offsetStart = recompiledAuxdataOffset;
      const offsetEnd = offsetStart + recompiledAuxdata.length;

      // Get the value from the onchain bytecode.
      const onchainAuxdata = onchainBytecode.slice(offsetStart, offsetEnd);
      if (
        // We need to validate the onchain auxdata is actually a valid CBOR object
        // If the recompiled auxdata length is different from the onchain auxdata length,
        // then `onchainAuxdata` will contain bytes that are not part of the auxdata.
        onchainAuxdata.length > 0 &&
        !(
          // We first try to decode the auxdata removing the auxdata length bytes,
          // if it fails we try to decode it as is, since some Vyper auxdata doesn't
          // include the auxdata length in the bytecode.
          isCborEncoded(onchainAuxdata.slice(0, -4)) ||
          isCborEncoded(onchainAuxdata)
        )
      ) {
        throw new Error(
          `Failed to decode onchain auxdata at offset ${offsetStart} with length ${onchainAuxdata.length}.`,
        );
      }

      if (transformationValues.cborAuxdata === undefined) {
        transformationValues.cborAuxdata = {};
      }

      if (onchainAuxdata.length === 0) {
        // Delete case: onchain bytecode has no auxdata at this offset.
        // By default Solidity adds 'fe' byte before the cborAuxdata when appending it
        const isFE =
          populatedRecompiledBytecode.slice(offsetStart - 2, offsetStart) ===
          'fe';
        if (!isFE) {
          throw new Error(
            `Unexpected byte before auxdata deletion at offset ${offsetStart - 2}`,
          );
        }
        // We need to include the `fe` byte in the offset for deletion
        const transformationOffset = recompiledAuxdataOffset - 2;
        // We need to add the `fe` byte in the length for deletion
        const transformationLength = (recompiledAuxdata.length + 2) / 2;

        // We remove the `fe` + auxdata from the recompiled bytecode
        populatedRecompiledBytecode =
          populatedRecompiledBytecode.slice(0, offsetStart - 2) +
          populatedRecompiledBytecode.slice(offsetEnd);

        transformations.push(
          AuxdataTransformation(
            'delete',
            transformationOffset / 2, // Convert length in bytes
            undefined,
            transformationLength,
          ),
        );
      } else {
        // Replace case: onchain bytecode has auxdata to apply at this offset.
        const transformationIndex = `${index + 1}`;
        const transformationLength =
          recompiledAuxdata.length !== onchainAuxdata.length
            ? recompiledAuxdata.length / 2
            : undefined;

        // Store auxdata length only when onchain and recompiled lengths differ.
        // We replace the auxdata in the recompiled bytecode with the onchain auxdata
        populatedRecompiledBytecode =
          populatedRecompiledBytecode.slice(0, offsetStart) +
          onchainAuxdata +
          populatedRecompiledBytecode.slice(offsetEnd);

        // We store the onchain auxdata value in the transformation values
        transformationValues.cborAuxdata[transformationIndex] =
          `0x${onchainAuxdata}`;

        transformations.push(
          AuxdataTransformation(
            'replace',
            recompiledAuxdataOffset / 2, // Convert length in bytes
            transformationIndex,
            transformationLength,
          ),
        );
      }
    });
    return {
      populatedRecompiledBytecode: `0x${populatedRecompiledBytecode}`,
      transformations,
      transformationValues,
    };
  } catch (error: any) {
    logError('Cannot populate bytecodes with the auxdata', { error });
    throw new Error('Cannot populate bytecodes with the auxdata');
  }
}
