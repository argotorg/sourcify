import { describe, it } from 'mocha';
import { expect } from 'chai';
import { SlangCompilation } from '../../src/Compilation/SlangCompilation';
import { CompilationError } from '../../src/Compilation/CompilationTypes';
import type { ISlangCompiler } from '../../src/Compilation/CompilationTypes';
import type {
  SlangOutput,
  SolarCborAuxdata,
} from '@ethereum-sourcify/compilers-types';

const SLANG_VERSION = '0.2.0+slang';
const target = { path: 'A.sol', name: 'A' };
const jsonInput = { language: 'Solidity', sources: {}, settings: {} };

// A trailer of Slang 0.2.0 with the given 32-byte metadata digest
function trailer(digest: string): string {
  return `0xa2646970667358221220${digest}65736c616e67430002000034`;
}

const CHILD_TRAILER = trailer('11'.repeat(32));
const OWN_TRAILER = trailer('22'.repeat(32));

// A compiler that returns the given trailers, or no cborAuxdata output
function fakeCompiler(
  cborAuxdata?: { creation: SolarCborAuxdata; runtime: SolarCborAuxdata },
  compilerName = 'slang',
): ISlangCompiler & { calls: number } {
  const compiler = {
    calls: 0,
    compile: async () => {
      compiler.calls++;
      return {
        contracts: {
          'A.sol': {
            A: {
              metadata: JSON.stringify({
                compiler: { name: compilerName, version: '0.2.0' },
              }),
              evm: {
                bytecode: {
                  object: '60805f5ffdfe',
                  linkReferences: {},
                  cborAuxdata: cborAuxdata?.creation,
                },
                deployedBytecode: {
                  object: '5f5ffdfe',
                  linkReferences: {},
                  cborAuxdata: cborAuxdata?.runtime,
                },
              },
            },
          },
        },
      } as unknown as SlangOutput;
    },
  };
  return compiler;
}

describe('SlangCompilation', () => {
  it('should request cborAuxdata and no output that Slang rejects', () => {
    const compilation = new SlangCompilation(
      fakeCompiler(),
      SLANG_VERSION,
      jsonInput,
      target,
    );
    const selection =
      compilation.jsonInput.settings.outputSelection?.['A.sol'].A;
    expect(selection).to.include('evm.bytecode.cborAuxdata');
    expect(selection).to.include('evm.deployedBytecode.cborAuxdata');
    expect(selection).to.include('evm.deployedBytecode.immutableReferences');
    expect(selection).to.not.include('evm.legacyAssembly');
  });

  it('should read the trailers of a factory in one compilation', async () => {
    const compiler = fakeCompiler({
      // The constructor and a function create the child: two copies of its trailer
      creation: {
        'A.sol:A': [{ offset: 716, value: OWN_TRAILER }],
        'A.sol:Child': [
          { offset: 935, value: CHILD_TRAILER },
          { offset: 528, value: CHILD_TRAILER },
        ],
      },
      runtime: {
        'A.sol:A': [{ offset: 541, value: OWN_TRAILER }],
        'A.sol:Child': [{ offset: 353, value: CHILD_TRAILER }],
      },
    });
    const compilation = new SlangCompilation(
      compiler,
      SLANG_VERSION,
      jsonInput,
      target,
    );
    await compilation.compile();
    await compilation.generateCborAuxdataPositions();
    expect(compilation.creationBytecodeCborAuxdata).to.deep.equal({
      '1': { offset: 528, value: CHILD_TRAILER },
      '2': { offset: 716, value: OWN_TRAILER },
      '3': { offset: 935, value: CHILD_TRAILER },
    });
    expect(compilation.runtimeBytecodeCborAuxdata).to.deep.equal({
      '1': { offset: 353, value: CHILD_TRAILER },
      '2': { offset: 541, value: OWN_TRAILER },
    });
    expect(compiler.calls).to.equal(1);
  });

  it('should return no trailers when CBOR is off', async () => {
    // With appendCBOR false Slang reports an empty object
    const compilation = new SlangCompilation(
      fakeCompiler({ creation: {}, runtime: {} }),
      SLANG_VERSION,
      { ...jsonInput, settings: { metadata: { appendCBOR: false } } },
      target,
    );
    await compilation.compile();
    await compilation.generateCborAuxdataPositions();
    expect(compilation.creationBytecodeCborAuxdata).to.deep.equal({});
    expect(compilation.runtimeBytecodeCborAuxdata).to.deep.equal({});
  });

  it('should fail when the output has no cborAuxdata', async () => {
    const compilation = new SlangCompilation(
      fakeCompiler(),
      SLANG_VERSION,
      jsonInput,
      target,
    );
    await compilation.compile();
    try {
      await compilation.generateCborAuxdataPositions();
      expect.fail('Expected error was not thrown');
    } catch (error: any) {
      expect(error).to.be.instanceOf(CompilationError);
      expect(error.code).to.equal('cannot_generate_cbor_auxdata_positions');
    }
  });

  it('should reject a build that does not know cborAuxdata', async () => {
    // The answer of the 2026-10-29 pre-release, shortened
    const message =
      'Standard JSON parsing: unknown variant `evm.bytecode.cborAuxdata`, expected one of `id`, `ast`';
    const compiler: ISlangCompiler = {
      compile: async () => {
        throw Object.assign(new Error('Compiler error'), {
          errors: [{ severity: 'error', type: 'Error', message }],
        });
      },
    };
    const compilation = new SlangCompilation(
      compiler,
      SLANG_VERSION,
      jsonInput,
      target,
    );
    try {
      await compilation.compile();
      expect.fail('Expected error was not thrown');
    } catch (error: any) {
      expect(error).to.be.instanceOf(CompilationError);
      expect(error.code).to.equal('unsupported_compiler_version');
    }
  });

  it('should keep other compiler errors', async () => {
    const compiler: ISlangCompiler = {
      compile: async () => {
        throw Object.assign(new Error('Compiler error'), {
          errors: [
            { severity: 'error', type: 'Error', message: 'Expected ";"' },
          ],
        });
      },
    };
    const compilation = new SlangCompilation(
      compiler,
      SLANG_VERSION,
      jsonInput,
      target,
    );
    try {
      await compilation.compile();
      expect.fail('Expected error was not thrown');
    } catch (error: any) {
      expect(error).to.be.instanceOf(CompilationError);
      expect(error.code).to.equal('compiler_error');
    }
  });

  it('should accept a pre-release version', () => {
    const compilation = new SlangCompilation(
      fakeCompiler(),
      'v0.1.0-pre.2026-11-12+slang',
      jsonInput,
      target,
    );
    expect(compilation.compilerVersion).to.equal('0.1.0-pre.2026-11-12+slang');
  });

  it('should reject an output whose metadata does not name Slang', async () => {
    const compilation = new SlangCompilation(
      fakeCompiler({ creation: {}, runtime: {} }, 'solar'),
      SLANG_VERSION,
      jsonInput,
      target,
    );
    try {
      await compilation.compile();
      expect.fail('Expected error was not thrown');
    } catch (error: any) {
      expect(error).to.be.instanceOf(CompilationError);
      expect(error.code).to.equal('invalid_compiler_version');
    }
  });

  it('should reject solc and Solar versions', () => {
    for (const version of [
      '0.8.28+commit.7893614a',
      '0.2.0',
      '0.8.38+commit.e7a91fc7.solar.0.3.0',
    ]) {
      expect(
        () => new SlangCompilation(fakeCompiler(), version, jsonInput, target),
      )
        .to.throw(CompilationError)
        .with.property('code', 'invalid_compiler_version');
    }
  });
});
