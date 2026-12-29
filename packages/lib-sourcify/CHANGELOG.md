# Changelog for `@ethereum-sourcify/lib-sourcify`

All notable changes to this project will be documented in this file.

## @ethereum-sourcify/lib-sourcify@4.0.0 - 2026-12-17

- Store the compiler's exact metadata text (#3108)
- feat(vyper): store transient storage layouts (#2881)
- fix(lib-sourcify): do not run out of heap on a large RPC response (#3122)
- Find metadata variations in the compiler's own text (#3110)
- Update dependencies

## @ethereum-sourcify/lib-sourcify@3.8.3 - 2026-12-03

- fix(lib-sourcify): prevent prototype pollution in library conversion (#3096)
- fix(lib-sourcify): check the call protection immutable of viaIR libraries
- fix(lib-sourcify): harden the fetch of missing sources from the IPFS gateway and limit its total time
- fix(lib-sourcify): refuse a runtime match when one immutable has different values at its references

## @ethereum-sourcify/lib-sourcify@3.8.2 - 2026-11-30

- Update dependencies

## @ethereum-sourcify/lib-sourcify@3.8.1 - 2026-11-17

- fix(lib-sourcify): require the contract address in the library call protection (#3072)
- fix: check the deployed code of a factory creation transaction (#3073)
- Harden input validation for Fe source paths and compiler versions (#3074)
- Update dependencies

## @ethereum-sourcify/lib-sourcify@3.8.0 - 2026-11-03

- fix: harden source fetching, match transformations and Blockscout key handling (GHSA-q975-797r-6pmw) (#3039)
- fix(lib-sourcify): verify contracts with libraries compiled with solc < 0.4.10 (#3045)
- feat: verify contracts compiled with Solar (#3050)
- Update dependencies

## @ethereum-sourcify/lib-sourcify@3.7.4 - 2026-10-21

- fix(monitor): send each new contract to the server only once (#3027)
- refactor(lib-sourcify): replace @fairdatasociety/bmt-js with in-house bzzr1 hash (#3019)

## @ethereum-sourcify/lib-sourcify@3.7.3 - 2026-10-05

- fix: replace retired ipfs.io gateway defaults (#2985)
- fix(lib-sourcify): mark RPCs that answer 401/403 as unhealthy, log RPC errors compactly (#2999)
- Update dependencies

## @ethereum-sourcify/lib-sourcify@3.7.2 - 2026-09-22

- fix(lib-sourcify): fix infinite loop in ipfsHash for empty input (#2975)

## @ethereum-sourcify/lib-sourcify@3.7.1 - 2026-09-01

- fix(lib-sourcify): find all occurrences of repeated auxdata in bytecode (#2934)
- Remove blocksScanApi creation-tx fetcher (#2948)
- fix: fall back to traces when a creation tx creates the verified contract internally (#2946)

## @ethereum-sourcify/lib-sourcify@3.7.0 - 2026-08-20

- fix(lib-sourcify): drop stale keccak256 when generating auxdata positions (#2876)
- fix(lib-sourcify): compare creation-tx contractAddress case-insensitively (#2883)
- fix(lib-sourcify): throw specific error when compiler does not output deployedBytecode (#2890)
- fix(lib-sourcify): don't store sources unused by the compilation target (#2901)
- fix: prevent and auto-recover stuck v2 verification jobs (compiler OOM/hang) (#2880) (#2886)

## @ethereum-sourcify/lib-sourcify@3.6.1 - 2026-07-06

- update dependencies

## @ethereum-sourcify/lib-sourcify@3.6.0 - 2026-06-16

- Reduce standard JSON input to the fields we store (#2823)
- fix(lib-sourcify): support legacy Vyper immutable tails (#2817)

## @ethereum-sourcify/lib-sourcify@3.5.3 - 2026-05-27

- clear deployer and blockNumber when creationTransactionHash validation fails (#2803)
- Update dependencies

## @ethereum-sourcify/lib-sourcify@3.5.2 - 2026-05-21

- feat: add hidden chain config option to filter chains from public listings
  #2780
- feat: fetch chain config from remote URL and remove HTML scraping
  #2709
- Update dependencies

## @ethereum-sourcify/lib-sourcify@3.5.1 - 2026-05-06

- fix(lib-sourcify): normalize old Vyper beta versions from Etherscan (#2748)
- fix: gate Vyper outputSelection fields by compiler version (#2765)

## @ethereum-sourcify/lib-sourcify@3.5.0 - 2026-04-14

- Add support for Vyper integrity hash (#2715)
- Handle etherscan Solidity malformed version (#2732)
- Support Vyper storage_layout_overrides, storage layout, and creation sourceMap (#2739)
- support custom Etherscan-compatible API URLs (#2738)
- Don't misdiagnose extra_file_input_bug for pre-0.4.7 contracts (#2735)

## @ethereum-sourcify/lib-sourcify@3.4.0 - 2026-03-30

- feat: add Fe language support for smart contract verification (#2692)
- feat: add NodeReal nr_getContractCreationTransaction for BSC mainnet (#2702)

## @ethereum-sourcify/lib-sourcify@3.3.0 - 2026-03-17

- Support all Solidity versions >= 0.1.3 (#2652)
- Add transientStorageLayout to compiler output (#2689)

## @ethereum-sourcify/lib-sourcify@3.2.0 - 2026-03-02

- Support verification when cbor auxdata lengths differ between onchain and recompilation (#2619)

## @ethereum-sourcify/lib-sourcify@3.1.1 - 2026-01-20

- Remove Meter API fetching from contract creation utilities (#2578)
- Add `getCreatedAddressesFromBlockTraces` method to `SourcifyChain` (#2585)
- Improve log levels (#2601)
- Update dependencies

## @ethereum-sourcify/lib-sourcify@3.1.0 - 2026-01-07

- Add support for Yul compilation and verification (#2521)

## @ethereum-sourcify/lib-sourcify@3.0.5 - 2025-12-15

- Fix v2 etherscan error handling (#2523)\
- Update dependencies

## @ethereum-sourcify/lib-sourcify@3.0.4 - 2025-11-19

- Turn @typescript-eslint/consistent-type-imports rule on (#2496)
- Support contracts without auxdata (#2456)
- update dependencies

## @ethereum-sourcify/lib-sourcify@3.0.3 - 2025-11-04

- update dependencies

## @ethereum-sourcify/lib-sourcify@3.0.2 - 2025-10-30

- Only count timeouts and network errors as rpc failures (#2473)

## @ethereum-sourcify/lib-sourcify@3.0.1 - 2025-10-28

- support Vyper contract for version <0.3.10 with constructor properties (#2454)

## @ethereum-sourcify/lib-sourcify@3.0.0 - 2025-10-16

- Introduce Circuit Breaker pattern for failing rpcs on SourcifyChain and restructure rpc properties (#2404)
  - This changes the new SourcifyChain() contrcutor and requires a major release
- Update dependencies

## @ethereum-sourcify/lib-sourcify@2.3.1 - 2025-09-18

- Fix empty Vyper settings in json (#2346)

## @ethereum-sourcify/lib-sourcify@2.3.0 - 2025-08-25

- Move Etherscan utils to lib-sourcify (#2297)
- Use consistent ethers version and JsonFragment instead of abitype
- Handle legacyAssembly without .auxdata for solc <=0.4.11
- Add tests for pre-0.4.11 solc cborAuxdata handling
- Throw on pre-0.4.11 Solidity versions in lib-sourcify
- Pre 0.4.11 cbor auxdata (#2277)
- Add support for `ContractFileName` in the Import From Etherscan (#2312)
- Update dependencies

## @ethereum-sourcify/lib-sourcify@2.2.2 - 2025-08-12

- Clean compiler version in compilation classes (#2295)
- Rpcs housekeeping and removing URL logs with API Keys (#2283)

## @ethereum-sourcify/lib-sourcify@2.2.1 - 2025-08-11

- update dependencies

## @ethereum-sourcify/lib-sourcify@2.2.0 - 2025-08-04

- Add PreRunCompilation class to handle compilations for already compiled contracts
- update Node.js engine version to >=22.0.0 in package.json files (#2269)
- update dependencies

## @ethereum-sourcify/lib-sourcify@2.1.5 - 2025-07-09

- update dependencies

## @ethereum-sourcify/lib-sourcify@2.1.4 - 2025-06-18

- Add a new CompilationError code `compiler_error` and include the full compiler error output in the thrown CompilationError

## @ethereum-sourcify/lib-sourcify@2.1.3 - 2025-05-20

- Remove creatorTxHash's undefined assignment when creation match fails (#2154)
- Fix findAuxdataPositions handling the case of multiple equal auxdata (#2159)

## @ethereum-sourcify/lib-sourcify@2.1.2 - 2025-05-12

- Add support for zeroed-out placeholders to accept bytecodes from the database (#2150)
- Handle : characters in contract paths correctly (#2143)

## @ethereum-sourcify/lib-sourcify@2.1.1 - 2025-05-06

- Update creation information only if `extractConstructorArgumentsTransformation` doesn't throw

## @ethereum-sourcify/lib-sourcify@2.1.0 - 2025-04-30

- Remove environment variables for enabling lib-sourcify to run in the browser
- Add configuration functions in replacement of environment variables
- Add documentation about running lib-sourcify in the browser
- Update dependencies

## @ethereum-sourcify/lib-sourcify@2.0.0 - 2025-04-09

- (Breaking change) Complete refactoring of the verification flow (#1845)
- Add Validation classes and types (#1851)
- Add Compilation classes and types (#1849)
- Implement tests for the new verification flow
- Implement SolidityMetadataContract (#1869)
- Add Verification classes (#1879)
- Improve auxdata position generation return types and error handling (#1993)
- Add VerificationExport (#1994)

## @ethereum-sourcify/lib-sourcify@1.13.0 - 2025-03-19

- Use @ethereum-sourcify/compilers package instead of built-in compiler
- Update dependencies

## @ethereum-sourcify/lib-sourcify@1.12.1 - 2025-02-18

- update dependencies

## @ethereum-sourcify/lib-sourcify@1.12.0 - 2025-02-06

- Fix perfect creation matching when CBOR is not at the end

## @ethereum-sourcify/lib-sourcify@1.11.0 - 2025-01-08

- Add Vyper verification support
- Update dependencies

## @ethereum-sourcify/lib-sourcify@1.10.1 - 2024-12-11

- Add SourcifyChain.getStorageAt
- Update dependencies

## @ethereum-sourcify/lib-sourcify@1.10.0 - 2024-10-29

- Add RPCs with trace support in SourcifyChains
- Add support for getting the tx traces from `trace_transaction` and `debug_traceTransaction` type traces.
- Update packages

## @ethereum-sourcify/lib-sourcify@1.9.3 - 2024-10-14

- Add routescan for creatorTx fetching and types
- Update packages

## @ethereum-sourcify/lib-sourcify@1.9.2 - 2024-09-17

- Fix wrong bytecode comparison on creation bytecode matching, use .startsWith() instead
- Fix the check for already existing partial match
- Added test for above cases

## @ethereum-sourcify/lib-sourcify@1.9.1 - 2024-08-29

- Add custom headers for the IPFS Gateway
- Fix passing the runtimeMatch when matching with the creation bytecode
- Add logs
- Update packages

## @ethereum-sourcify/lib-sourcify@1.9.0 - 2024-07-25

- Update dependencies
- Fix saving the user input metadata.json instead of the compiler's output metadata.json
- Use linkReferences to find and parse linked libraries in the bytecode instead of the placeholder. Also save fully qualified lib names in the transformations instead of placeholders.
- Change Transformation names to be consistent with Transformations and TransormationValues

## @ethereum-sourcify/lib-sourcify@1.8.0 - 2024-05-14

- Support for verification with double metadata hash (auxdata)
- Added test for multiple auxdata
- Change error logs to info level

## @ethereum-sourcify/lib-sourcify@1.7.5 - 2024-04-23

- Add log to fetching bytecode

## @ethereum-sourcify/lib-sourcify@1.7.4 - 2023-04-04

- Add function to export the minimum information to reconstruct the CheckedContract

## @ethereum-sourcify/lib-sourcify@1.7.3 - 2023-03-28

- Update logging

## @ethereum-sourcify/lib-sourcify@1.7.2 - 2023-03-14

- Fix bytecode transformations

## @ethereum-sourcify/lib-sourcify@1.7.1 - 2023-02-26

- Fix `fsevents` to the `optionalDependencies` for Linux builds.

## @ethereum-sourcify/lib-sourcify@1.7.0 - 2023-02-22

- Support verification for bytecode containing multiple auxdatas.
  - Use `generateCborAuxdataPositions` to locate the auxdata positions in the bytecode and ignore them for a partial match.
- Add `blockNumber`, `txIndex`, and `deployer` to the `Match` type

## @ethereum-sourcify/lib-sourcify@1.6.2 - 2023-01-03

- Don't fetch `creationTx` twice
- More detailed debug logging.

## @ethereum-sourcify/lib-sourcify@1.6.1 - 2023-12-19

- Bump Typscript version and move the dependency to project root.
- Change SourcifyChainExtension types, according to the new sourcify-server's `sourcify-chains.json` format.

## @ethereum-sourcify/lib-sourcify@1.6.0 - 2023-11-23

- Remove solc as a dependency, now it must be included implementing the `ISolidityCompiler` interface
- fix `extra-file-input-bug`

## @ethereum-sourcify/lib-sourcify@1.5.0 - 2023-11-03

- Remove solc as a dependency, now the solidity compiler needs to be passed to the functions using it.
- Rename deployedBytecode into runtimeBytecode
- Use `fetchContractCreationTxUsing` object to scrape
- Always comoapile with emscripten for nightlies and versions <0.4.10
- Support creationMatch vs runtimeMatch

## @ethereum-sourcify/lib-sourcify@1.4.2 - 2023-10-19

- Bump to sync the tags on master

## @ethereum-sourcify/lib-sourcify@1.4.1 - 2023-10-18

- Remove `typeRoots` from `tsconfig.json`

## @ethereum-sourcify/lib-sourcify@1.4.0 - 2023-10-09

- Bump `ethers` to `6.7.1`
- Bump `solc` to `0.8.21`
- Split `MetadataSources` type to `MetadataSourceMap` and `MetadataSource`
- Remove package-lock.json as it is managed by root package.json by lerna

## @ethereum-sourcify/lib-sourcify@1.3.2 - 2023-09-04

- Use `https://binaries.soliditylang.org` instead of `https://github.com/ethereum/solc-bin/raw/gh-pages` for Solidity compiler binaries

## Older releases

Previously, the releases were not done one separate modules of Sourcify but for the repository as a whole.
You can find the changelog for those releases in [older releases](https://github.com/argotorg/sourcify/releases) for this repository.
