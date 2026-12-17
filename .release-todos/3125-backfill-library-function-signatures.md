## after

- Run `services/database/schema-updates/backfill-library-function-signatures.mjs` on the production database (issue #3123). First run it without `--apply` and with `--report` to check the counts, then with `--apply`. It compiles about 80k library compilations again, with only `evm.methodIdentifiers`.
- Check the report for the statuses `compile_failed`, `apply_failed` and `failed`. These compilations were not changed. Run the script again for them, or look at them by hand.
- If the staging database was backfilled before this release reached staging, run the script on staging again: libraries verified in between still have the old signatures.
