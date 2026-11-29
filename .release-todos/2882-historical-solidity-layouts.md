## after

- Run the database service's `massive-replace` command with `CONFIG_FILE_PATH=./config-backfill-solidity-storage-layout.js`. Use a dedicated private repair instance for `API_BASE_URL`, an empty checkpoint directory for `CURRENT_VERIFIED_CONTRACT_PATH` and `STORE_FAILED_CONTRACT_IDS=true`. Try one row with `PROCESS_ONLY_ONE=true` before starting the batch. Restart with the same checkpoint after an interruption. A fresh checkpoint retries rows still missing a layout. The query selects one unambiguous deployment per compilation in the eligible solc range (0.4.7 inclusive to 0.5.13 exclusive).

- With the default batch size of 5, the two-second pause between successful batches alone takes about 22 hours for 197,735 rows. Allow additional time for compilation and the five-second pause after a failed batch. Use measured repair throughput to set `BATCH_SIZE`, `BATCH_DELAY_SECONDS` and `ERROR_DELAY_SECONDS` on the dedicated instance.
