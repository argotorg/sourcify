import { logWarn } from '../logger';
import { AbstractCompilation } from './AbstractCompilation';
import {
  AuxdataStyle,
  decode,
  getVyperAuxdataStyle,
  splitAuxdata,
  type VyperDecodedObject,
} from '@ethereum-sourcify/bytecode-utils';
import semver, { gte, lt } from 'semver';
import { isValidVyperVersion } from '@ethereum-sourcify/compilers-types';
import type {
  VyperJsonInput,
  VyperOutput,
  VyperOutputContract,
  ImmutableReferences,
  LinkReferences,
} from '@ethereum-sourcify/compilers-types';
import type {
  CompilationLanguage,
  CompilationTarget,
  CompiledContractCborAuxdata,
  IVyperCompiler,
} from './CompilationTypes';
import { CompilationError } from './CompilationTypes';
import {
  isValidImmutableLength,
  needsLegacyVyperIrForImmutables,
  returnLegacyVyperImmutableReferences,
} from './legacyVyperImmutablesHelpers';

export function returnFixedVyperVersion(compilerVersion: string): string {
  if (!isValidVyperVersion(compilerVersion)) {
    throw new CompilationError({ code: 'invalid_compiler_version' });
  }
  if (semver.valid(compilerVersion)) {
    return compilerVersion;
  }
  // Versions with an a, b or rc suffix are not semver. Remove the suffix.
  const [version, build] = compilerVersion.split('+');
  const fixedVersion = version.replace(/(a|b|rc)\d+$/, '');
  const result = build ? `${fixedVersion}+${build}` : fixedVersion;
  // Leading zeros or very large numbers are not semver.
  if (!semver.valid(result)) {
    throw new CompilationError({ code: 'invalid_compiler_version' });
  }
  return result;
}

const VYPER_PRERELEASE_TAGS: Record<string, string> = {
  a: 'alpha',
  b: 'beta',
  rc: 'rc',
};

/**
 * Convert a Vyper version to semver and keep its prerelease tag, for example
 * 0.4.1b4+commit.4507d2a6 -> 0.4.1-beta.4. returnFixedVyperVersion drops the
 * tag, so use this for checks that fall between prereleases of one version.
 */
export function vyperVersionToSemverPrerelease(
  compilerVersion: string,
): string {
  const [version] = compilerVersion.split('+');
  return version.replace(
    /(a|b|rc)(\d+)$/,
    (_, tag: string, number: string) =>
      `-${VYPER_PRERELEASE_TAGS[tag]}.${number}`,
  );
}

export function returnAuxdataStyle(
  compilerVersion: string,
):
  | AuxdataStyle.VYPER_LT_0_3_4
  | AuxdataStyle.VYPER_LT_0_3_5
  | AuxdataStyle.VYPER_LT_0_3_10
  | AuxdataStyle.VYPER {
  return getVyperAuxdataStyle(compilerVersion);
}

export function returnImmutableReferences(
  compilerVersion: string,
  creationBytecode: string,
  runtimeBytecode: string,
  auxdataStyle: AuxdataStyle,
  compilerOutput?: VyperOutput,
  compilationTarget?: CompilationTarget,
): ImmutableReferences {
  let immutableReferences: ImmutableReferences = {};
  if (gte(compilerVersion, '0.3.10')) {
    try {
      const { immutableSize } = decode(
        creationBytecode,
        auxdataStyle,
      ) as VyperDecodedObject;
      if (
        immutableSize !== undefined &&
        isValidImmutableLength(immutableSize)
      ) {
        immutableReferences = {
          '0': [
            {
              length: immutableSize,
              start: runtimeBytecode.substring(2).length / 2,
            },
          ],
        };
      }
    } catch (e) {
      logWarn('Cannot decode vyper contract bytecode', {
        creationBytecode: creationBytecode,
      });
    }
  } else if (
    needsLegacyVyperIrForImmutables(compilerVersion) &&
    compilationTarget !== undefined
  ) {
    immutableReferences = returnLegacyVyperImmutableReferences(
      compilerOutput,
      compilationTarget,
      runtimeBytecode,
    );
  }
  return immutableReferences;
}

/**
 * Abstraction of a vyper compilation
 */
export class VyperCompilation extends AbstractCompilation {
  public language: CompilationLanguage = 'Vyper';
  // Use declare to override AbstractCompilation's types to target Vyper types
  declare jsonInput: VyperJsonInput;
  declare compilerOutput?: VyperOutput;
  declare compileAndReturnCompilationTarget: (
    forceEmscripten: boolean,
  ) => Promise<VyperOutputContract>;

  // Specify the auxdata style, used for extracting the auxdata from the compiler output
  public auxdataStyle:
    | AuxdataStyle.VYPER
    | AuxdataStyle.VYPER_LT_0_3_10
    | AuxdataStyle.VYPER_LT_0_3_5
    | AuxdataStyle.VYPER_LT_0_3_4;

  // Vyper version is not semver compliant, so we need to handle it differently
  public compilerVersionCompatibleWithSemver: string;

  initVyperJsonInput() {
    const outputs = [
      'abi',
      'ast',
      'interface',
      'evm.bytecode.object',
      'evm.bytecode.opcodes',
      'evm.deployedBytecode.object',
      'evm.deployedBytecode.opcodes',
      'evm.deployedBytecode.sourceMap',
      'evm.methodIdentifiers',
    ];

    // userdoc and devdoc are only supported from 0.2.0 onwards
    if (gte(this.compilerVersionCompatibleWithSemver, '0.2.0')) {
      outputs.push('userdoc');
      outputs.push('devdoc');
    }

    // Only the legacy immutables helper reads `ir`. Vyper 0.5.0 rejects the
    // `ir` output for contracts with unbounded types (Bytes[INF]).
    if (
      needsLegacyVyperIrForImmutables(this.compilerVersionCompatibleWithSemver)
    ) {
      outputs.push('ir');
    }

    const versionWithPrerelease = vyperVersionToSemverPrerelease(
      this.compilerVersion,
    );

    // The Standard JSON formatter began returning layout in 0.4.1b4.
    if (gte(versionWithPrerelease, '0.4.1-beta.4')) {
      outputs.push('layout');
    }

    // evm.bytecode.sourceMap is only supported from 0.4.0rc4 onwards
    if (gte(versionWithPrerelease, '0.4.0-rc.4')) {
      outputs.push('evm.bytecode.sourceMap');
    }

    const outputSelection: Record<string, string[]> = {
      [this.compilationTarget.path]: outputs,
    };
    // The legacy Standard JSON formatter indexes this map for every source.
    // Module-capable releases compile only the selected targets.
    if (lt(this.compilerVersionCompatibleWithSemver, '0.4.0-0')) {
      for (const path of Object.keys(this.jsonInput.sources)) {
        if (path !== this.compilationTarget.path)
          outputSelection[path] = ['ast'];
      }
    }
    this.jsonInput.settings = { ...this.jsonInput.settings, outputSelection };
  }

  public constructor(
    public compiler: IVyperCompiler,
    compilerVersion: string,
    jsonInput: VyperJsonInput,
    public compilationTarget: CompilationTarget,
  ) {
    super(compilerVersion, jsonInput);

    // Vyper beta and rc versions are not semver compliant, so we need to handle them differently
    this.compilerVersionCompatibleWithSemver = returnFixedVyperVersion(
      this.compilerVersion,
    );

    this.auxdataStyle = returnAuxdataStyle(
      this.compilerVersionCompatibleWithSemver,
    );

    this.initVyperJsonInput();
  }

  get immutableReferences(): ImmutableReferences {
    return returnImmutableReferences(
      this.compilerVersionCompatibleWithSemver,
      this.creationBytecode,
      this.runtimeBytecode,
      this.auxdataStyle,
      this.compilerOutput,
      this.compilationTarget,
    );
  }

  get runtimeLinkReferences(): LinkReferences {
    // Vyper doesn't support libraries
    return {};
  }

  get creationLinkReferences(): LinkReferences {
    // Vyper doesn't support libraries
    return {};
  }

  public async compile() {
    await this.compileAndReturnCompilationTarget(false);
  }
  /**
   * Generate the cbor auxdata positions for the creation and runtime bytecodes.
   */
  public async generateCborAuxdataPositions() {
    try {
      const [, runtimeAuxdataCbor, runtimeCborLengthHex] = splitAuxdata(
        this.runtimeBytecode,
        this.auxdataStyle,
      );

      // Vyper 0.3.10 and higher does not have CBOR auxdata in the runtime bytecode
      if (
        runtimeAuxdataCbor &&
        runtimeCborLengthHex !== undefined &&
        (this.auxdataStyle === AuxdataStyle.VYPER_LT_0_3_10 ||
          this.auxdataStyle === AuxdataStyle.VYPER_LT_0_3_5)
      ) {
        this._runtimeBytecodeCborAuxdata = this.tryGenerateCborAuxdataPosition(
          this.runtimeBytecode,
          runtimeAuxdataCbor,
          runtimeCborLengthHex,
        );
      } else {
        this._runtimeBytecodeCborAuxdata = {};
      }

      const [, creationAuxdataCbor, creationCborLengthHex] = splitAuxdata(
        this.creationBytecode,
        this.auxdataStyle,
      );

      if (!creationAuxdataCbor || creationCborLengthHex === undefined) {
        this._creationBytecodeCborAuxdata = {};
        return;
      }
      this._creationBytecodeCborAuxdata = this.tryGenerateCborAuxdataPosition(
        this.creationBytecode,
        creationAuxdataCbor,
        creationCborLengthHex,
      );
    } catch (error) {
      logWarn('Cannot generate cbor auxdata positions', {
        error,
      });
      throw new CompilationError({
        code: 'cannot_generate_cbor_auxdata_positions',
      });
    }
  }

  private tryGenerateCborAuxdataPosition(
    bytecode: string,
    auxdataCbor: string,
    cborLengthHex: string,
  ): CompiledContractCborAuxdata {
    const auxdataFromRawBytecode = `${auxdataCbor}${cborLengthHex}`;

    // Handles vyper lower than 0.3.10 in which the auxdata length bytes count
    const auxdataLengthOffset =
      this.auxdataStyle === AuxdataStyle.VYPER_LT_0_3_10 ? 2 : 0;

    return {
      '1': {
        offset:
          // we divide by 2 because we store the length in bytes (without 0x)
          bytecode.substring(2).length / 2 -
          parseInt(
            cborLengthHex ||
              'b' /** handles vyper lower than 0.3.5 in which cborLengthHex is '' */,
            16,
          ) -
          auxdataLengthOffset,
        value: `0x${auxdataFromRawBytecode}`,
      },
    };
  }

  // Override the bytecodes' getter methods to not duplicate the 0x prefix
  get creationBytecode() {
    return this.contractCompilerOutput.evm.bytecode.object;
  }
  get runtimeBytecode() {
    return this.contractCompilerOutput.evm.deployedBytecode.object;
  }
}
