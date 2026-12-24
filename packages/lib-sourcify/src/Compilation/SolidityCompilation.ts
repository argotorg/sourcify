import { AuxdataStyle, splitAuxdata } from '@ethereum-sourcify/bytecode-utils';
import semver from 'semver';
import {
  AbstractCompilation,
  findContractInCompilerOutput,
} from './AbstractCompilation';
import type {
  ImmutableReferences,
  SolidityJsonInput,
  SolidityOutput,
  SolidityOutputContract,
  LinkReferences,
} from '@ethereum-sourcify/compilers-types';
import type {
  CompilationLanguage,
  CompilationTarget,
  ISolidityCompiler,
} from './CompilationTypes';
import { CompilationError } from './CompilationTypes';
import {
  findAuxdataPositions,
  findAuxdatasInLegacyAssembly,
} from './auxdataUtils';
import { logWarn } from '../logger';
import { normalizeLegacyLinkReferences } from './legacyLinkReferences';
import { generateHistoricalSolidityStorageLayout } from './solidityStorageLayout';

export const DEFAULT_OUTPUT_SELECTION_FIELDS = [
  'abi',
  'devdoc',
  'userdoc',
  'storageLayout',
  'transientStorageLayout',
  'evm.legacyAssembly',
  'evm.bytecode.object',
  'evm.bytecode.sourceMap',
  'evm.bytecode.linkReferences',
  'evm.bytecode.generatedSources',
  'evm.deployedBytecode.object',
  'evm.deployedBytecode.sourceMap',
  'evm.deployedBytecode.linkReferences',
  'evm.deployedBytecode.immutableReferences',
  'metadata',
] as const;

export function supportsHistoricalSolidityStorageLayoutExtraction(
  version: string,
): boolean {
  // Before 0.4.7, bytecode did not bind the source through compiler metadata.
  // Distinct source layouts can therefore deduplicate to one compiled_contracts
  // row, which cannot safely carry a source-specific storageLayout artifact.
  return semver.gte(version, '0.4.7') && semver.lt(version, '0.5.13');
}

/**
 * Abstraction of a solidity compilation
 */
export class SolidityCompilation extends AbstractCompilation {
  public language: CompilationLanguage = 'Solidity';
  // Use declare to override AbstractCompilation's types to target Solidity types
  declare jsonInput: SolidityJsonInput;
  declare compilerOutput?: SolidityOutput;
  declare compileAndReturnCompilationTarget: (
    forceEmscripten: boolean,
  ) => Promise<SolidityOutputContract>;

  // Specify the auxdata style, used for extracting the auxdata from the compiler output
  readonly auxdataStyle: AuxdataStyle.SOLIDITY = AuxdataStyle.SOLIDITY;

  public constructor(
    public compiler: ISolidityCompiler,
    compilerVersion: string,
    jsonInput: SolidityJsonInput,
    public compilationTarget: CompilationTarget,
  ) {
    super(compilerVersion, jsonInput);

    if (semver.lt(this.compilerVersion, '0.1.3')) {
      throw new CompilationError({
        code: 'unsupported_compiler_version',
      });
    }

    this.initSolidityJsonInput();
  }

  initSolidityJsonInput() {
    const outputSelection: Record<string, Record<string, string[]>> = {
      [this.compilationTarget.path]: {
        [this.compilationTarget.name]: [...DEFAULT_OUTPUT_SELECTION_FIELDS],
      },
    };
    if (
      supportsHistoricalSolidityStorageLayoutExtraction(this.compilerVersion)
    ) {
      (outputSelection['*'] ??= {})[''] = [
        semver.gte(this.compilerVersion, '0.4.12') ? 'ast' : 'legacyAST',
      ];
    }
    this.jsonInput.settings.outputSelection = outputSelection;
  }

  /** Generates an edited contract with a space at the end of each source file to create a different source file hash and consequently a different metadata hash.
   * This differenence is then used to determine the positions of the auxdata in the raw bytecode.
   */
  public async generateEditedContract(compilerSettings: {
    version: string;
    solcJsonInput: SolidityJsonInput;
    forceEmscripten: boolean;
  }) {
    const newCompilerSettings: {
      version: string;
      solcJsonInput: SolidityJsonInput;
      forceEmscripten: boolean;
    } = JSON.parse(JSON.stringify(compilerSettings));
    // The auxdata comparison only reads contract outputs on this second compile.
    const selection =
      newCompilerSettings.solcJsonInput.settings.outputSelection;
    if (selection?.['*']?.['']) {
      delete selection['*'][''];
      if (Object.keys(selection['*']).length === 0) delete selection['*'];
    }
    Object.values(newCompilerSettings.solcJsonInput.sources).forEach(
      (source) => {
        source.content += ' ';
        // Drop the now-stale keccak256 so solc doesn't reject the edited source.
        // See https://github.com/argotorg/sourcify/pull/2876
        delete source.keccak256;
      },
    );
    return await this.compiler.compile(
      newCompilerSettings.version,
      newCompilerSettings.solcJsonInput,
      newCompilerSettings.forceEmscripten,
    );
  }

  /**
   * Finds the positions of the auxdata in the runtime and creation bytecodes.
   * Saves the CborAuxdata position (offset) and value in the runtime- and creationBytecodeCborAuxdata fields.
   */
  public async generateCborAuxdataPositions(forceEmscripten = false) {
    try {
      // Handle legacy Solidity versions with different auxdata support
      // CBOR auxdata was introduced in Solidity 0.4.7 https://github.com/argotorg/solidity/releases/tag/v0.4.7
      if (semver.lt(this.compilerVersion, '0.4.7')) {
        // No auxdata exists in versions before 0.4.7
        this._creationBytecodeCborAuxdata = {};
        this._runtimeBytecodeCborAuxdata = {};
        return;
      }

      // For versions 0.4.7-0.4.11, auxdata exists but is not in legacyAssembly https://github.com/argotorg/sourcify/issues/2217
      if (semver.lte(this.compilerVersion, '0.4.11')) {
        // Extract auxdata directly from the end of bytecodes using splitAuxdata
        // Runtime bytecode auxdata
        const [, runtimeAuxdataCbor, runtimeCborLengthHex] = splitAuxdata(
          this.runtimeBytecode,
          this.auxdataStyle,
        );

        if (runtimeAuxdataCbor && runtimeCborLengthHex !== undefined) {
          const auxdataFromRawRuntimeBytecode = `${runtimeAuxdataCbor}${runtimeCborLengthHex}`;
          this._runtimeBytecodeCborAuxdata = {
            '1': {
              offset:
                this.runtimeBytecode.substring(2).length / 2 -
                parseInt(runtimeCborLengthHex, 16) -
                2, // bytecode has 2 bytes of cbor length prefix at the end
              value: `0x${auxdataFromRawRuntimeBytecode}`,
            },
          };
        } else {
          this._runtimeBytecodeCborAuxdata = {};
        }

        // Creation bytecode auxdata
        // We'll try to extract the auxdata from the end of the bytecode
        // If it's not at the end and somewhere else, there isn't much we can do. The verification will likely fail.
        const [, creationAuxdataCbor, creationCborLengthHex] = splitAuxdata(
          this.creationBytecode,
          this.auxdataStyle,
        );

        if (creationAuxdataCbor && creationCborLengthHex !== undefined) {
          const auxdataFromRawCreationBytecode = `${creationAuxdataCbor}${creationCborLengthHex}`;
          this._creationBytecodeCborAuxdata = {
            '1': {
              offset:
                this.creationBytecode.substring(2).length / 2 -
                parseInt(creationCborLengthHex, 16) -
                2, // bytecode has 2 bytes of cbor length prefix at the end
              value: `0x${auxdataFromRawCreationBytecode}`,
            },
          };
        } else {
          this._creationBytecodeCborAuxdata = {};
        }
        return;
      }

      // For versions > 0.4.11, use the existing legacyAssembly-based approach
      // Auxdata array extracted from the compiler's `legacyAssembly` field
      const auxdatasFromCompilerOutput = findAuxdatasInLegacyAssembly(
        (this.contractCompilerOutput as SolidityOutputContract).evm
          .legacyAssembly,
      );

      // Case: there is not auxadata
      if (auxdatasFromCompilerOutput.length === 0) {
        this._creationBytecodeCborAuxdata = {};
        this._runtimeBytecodeCborAuxdata = {};
        return;
      }

      // Case: there is only one auxdata, no need to recompile if we find both runtime and creation auxdata at the end of the bytecode (creation auxdata can be in a different place)
      if (auxdatasFromCompilerOutput.length === 1) {
        // Extract the auxdata from the end of the recompiled runtime bytecode
        const [, runtimeAuxdataCbor, runtimeCborLengthHex] = splitAuxdata(
          this.runtimeBytecode,
          this.auxdataStyle,
        );

        if (!runtimeAuxdataCbor || runtimeCborLengthHex === undefined) {
          throw new Error(
            'runtimeAuxdataCbor or runtimeCborLengthHex is undefined',
          );
        }

        const auxdataFromRawRuntimeBytecode = `${runtimeAuxdataCbor}${runtimeCborLengthHex}`;

        // we divide by 2 because we store the length in bytes (without 0x)
        this._runtimeBytecodeCborAuxdata = {
          '1': {
            offset:
              this.runtimeBytecode.substring(2).length / 2 -
              parseInt(runtimeCborLengthHex, 16) -
              2, // bytecode has 2 bytes of cbor length prefix at the end
            value: `0x${auxdataFromRawRuntimeBytecode}`,
          },
        };

        // Try to extract the auxdata from the end of the recompiled creation bytecode
        const [, creationAuxdataCbor, creationCborLengthHex] = splitAuxdata(
          this.creationBytecode,
          this.auxdataStyle,
        );

        // If we can find the auxdata at the end of the bytecode return; otherwise continue with `generateEditedContract`
        if (creationAuxdataCbor && creationCborLengthHex !== undefined) {
          const auxdataFromRawCreationBytecode = `${creationAuxdataCbor}${creationCborLengthHex}`;
          // we divide by 2 because we store the length in bytes (without 0x)
          this._creationBytecodeCborAuxdata = {
            '1': {
              offset:
                this.creationBytecode.substring(2).length / 2 -
                parseInt(creationCborLengthHex, 16) -
                2, // bytecode has 2 bytes of cbor length prefix at the end
              value: `0x${auxdataFromRawCreationBytecode}`,
            },
          };
          return;
        }
      }

      // Case: multiple auxdatas or creation auxdata not found at the end of the bytecode,
      // we need to recompile with a slightly edited file to check the differences
      const editedContractCompilerOutput = await this.generateEditedContract({
        version: this.compilerVersion,
        solcJsonInput: this.jsonInput,
        forceEmscripten,
      });
      const editedContract = findContractInCompilerOutput(
        editedContractCompilerOutput,
        this.compilationTarget,
      ) as SolidityOutputContract;

      const editedContractAuxdatasFromCompilerOutput =
        findAuxdatasInLegacyAssembly(editedContract.evm.legacyAssembly);

      // Potentially we already found runtimeBytecodeCborAuxdata in the case of creation auxdata not found at the end of the bytecode
      // so no need to call `findAuxdataPositions`
      if (this._runtimeBytecodeCborAuxdata === undefined) {
        this._runtimeBytecodeCborAuxdata = findAuxdataPositions(
          this.runtimeBytecode,
          `0x${editedContract.evm.deployedBytecode.object}`,
          auxdatasFromCompilerOutput,
          editedContractAuxdatasFromCompilerOutput,
        );
      }

      this._creationBytecodeCborAuxdata = findAuxdataPositions(
        this.creationBytecode,
        `0x${editedContract.evm.bytecode.object}`,
        auxdatasFromCompilerOutput,
        editedContractAuxdatasFromCompilerOutput,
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

  public async compile(forceEmscripten = false) {
    const contract =
      await this.compileAndReturnCompilationTarget(forceEmscripten);
    if (
      contract.storageLayout === undefined &&
      this.compilerOutput &&
      supportsHistoricalSolidityStorageLayoutExtraction(this.compilerVersion)
    ) {
      try {
        const storageLayout = generateHistoricalSolidityStorageLayout(
          this.compilerVersion,
          this.jsonInput,
          this.compilerOutput,
          this.compilationTarget,
        );
        if (storageLayout !== undefined) {
          contract.storageLayout = storageLayout;
        }
      } catch (error) {
        logWarn('Cannot recover historical Solidity storage layout', {
          error,
          compilerVersion: this.compilerVersion,
          compilationTarget: this.compilationTarget,
        });
      }
    }
    if (contract.metadata) {
      this._metadataText = contract.metadata;
      this._metadata = JSON.parse(contract.metadata.trim());
    } else {
      this._metadataText = undefined;
      this._metadata = undefined;
    }
    // solc-js writes a different `linkReferences` format for solc < 0.4.10
    contract.evm.bytecode.linkReferences = normalizeLegacyLinkReferences(
      contract.evm.bytecode.linkReferences,
      contract.evm.bytecode.object,
      this.jsonInput,
    );
    contract.evm.deployedBytecode.linkReferences =
      normalizeLegacyLinkReferences(
        contract.evm.deployedBytecode.linkReferences,
        contract.evm.deployedBytecode.object,
        this.jsonInput,
      );
  }

  get immutableReferences(): ImmutableReferences {
    const compilationTarget = this
      .contractCompilerOutput as SolidityOutputContract;
    return compilationTarget.evm.deployedBytecode.immutableReferences || {};
  }

  get runtimeLinkReferences(): LinkReferences {
    const compilationTarget = this
      .contractCompilerOutput as SolidityOutputContract;
    return compilationTarget.evm.deployedBytecode.linkReferences || {};
  }

  get creationLinkReferences(): LinkReferences {
    const compilationTarget = this
      .contractCompilerOutput as SolidityOutputContract;
    return compilationTarget.evm.bytecode.linkReferences || {};
  }
}
