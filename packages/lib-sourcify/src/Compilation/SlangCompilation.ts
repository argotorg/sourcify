import { parseSlangVersion } from '@ethereum-sourcify/compilers-types';
import type {
  SlangJsonInput,
  SlangOutput,
  SlangOutputContract,
} from '@ethereum-sourcify/compilers-types';
import { flattenSolarCborAuxdata } from './SolarCompilation';
import { SolidityCompilation } from './SolidityCompilation';
import type { ISlangCompiler } from './CompilationTypes';
import { CompilationError } from './CompilationTypes';

// No evm.legacyAssembly: Slang rejects it. cborAuxdata needs NomicFoundation/solx#976
export const SLANG_OUTPUT_SELECTION_FIELDS = [
  'abi',
  'devdoc',
  'userdoc',
  'storageLayout',
  'transientStorageLayout',
  'evm.bytecode.object',
  'evm.bytecode.sourceMap',
  'evm.bytecode.linkReferences',
  'evm.bytecode.cborAuxdata',
  'evm.deployedBytecode.object',
  'evm.deployedBytecode.sourceMap',
  'evm.deployedBytecode.linkReferences',
  'evm.deployedBytecode.immutableReferences',
  'evm.deployedBytecode.cborAuxdata',
  'metadata',
] as const;

// A build before NomicFoundation/solx#976 rejects the cborAuxdata selectors
function rejectsCborAuxdata(error: unknown): boolean {
  return (
    error instanceof CompilationError &&
    error.code === 'compiler_error' &&
    /unknown variant `evm\.(bytecode|deployedBytecode)\.cborAuxdata`/.test(
      error.message,
    )
  );
}

// A Solidity compilation with Slang, the version is <slang version>+slang
export class SlangCompilation extends SolidityCompilation {
  declare compiler: ISlangCompiler;
  declare jsonInput: SlangJsonInput;
  declare compilerOutput?: SlangOutput;

  assertSupportedVersion() {
    if (!parseSlangVersion(this.compilerVersion)) {
      throw new CompilationError({ code: 'invalid_compiler_version' });
    }
  }

  initSolidityJsonInput() {
    this.jsonInput.settings.outputSelection = {
      [this.compilationTarget.path]: {
        [this.compilationTarget.name]: [...SLANG_OUTPUT_SELECTION_FIELDS],
      },
    };
  }

  // Slang has no emscripten build, so forceEmscripten is ignored
  public async compile() {
    try {
      await super.compile(false);
    } catch (error) {
      if (rejectsCborAuxdata(error)) {
        throw new CompilationError({ code: 'unsupported_compiler_version' });
      }
      throw error;
    }
    if (this.metadata?.compiler?.name !== 'slang') {
      throw new CompilationError({ code: 'invalid_compiler_version' });
    }
  }

  // Slang reports the trailers in the shape of Solar
  public async generateCborAuxdataPositions() {
    const contract = this.contractCompilerOutput as SlangOutputContract;
    this._creationBytecodeCborAuxdata = flattenSolarCborAuxdata(
      contract.evm.bytecode.cborAuxdata,
    );
    this._runtimeBytecodeCborAuxdata = flattenSolarCborAuxdata(
      contract.evm.deployedBytecode.cborAuxdata,
    );
  }
}
