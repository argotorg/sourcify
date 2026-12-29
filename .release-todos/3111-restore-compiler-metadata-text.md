## after

Restore the compiler's exact metadata text in the old rows of `compiled_contracts_metadata` (#3111). The script changes only rows where the new text gives the IPFS hash in the bytecode, and it can run again after a stop.

Build once, because the script imports `lib-sourcify`: `npm install && npx lerna run build`. Then, in `services/database/schema-updates`:

- Staging database: run `node restore-compiler-metadata-text.mjs --dry-run` and check the counts. Then run it without `--dry-run`.
- Production database: the same two runs. Post the counts of the dry run in #3111. If the script stops, continue with `--start-after <last compilation id in the log>`.
- When the production run is finished, start the backfill of the IPFS pinner (sourcifyeth/ipfs-pinner, `deploy/gcp.md`). It must not start earlier, because it pins the stored text.
