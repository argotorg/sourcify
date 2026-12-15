## after

- Run `services/database/schema-updates/backfill-library-function-signatures.mjs` on the production database (issue #3123). First run it without `--apply` and with `--report` to check the counts, then with `--apply`. It compiles about 80k library compilations again, with only `evm.methodIdentifiers`.
- If the staging database was backfilled before this release reached staging, run the script on staging again: libraries verified in between still have the old signatures.
