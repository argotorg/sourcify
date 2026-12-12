/**
 * Restores the compiler's exact metadata text in compiled_contracts_metadata.
 *
 * Why: solc writes non-ASCII characters in the metadata JSON as \uXXXX
 * escapes, and it hashes exactly that text into the bytecode (the IPFS hash in
 * the CBOR auxdata). Before the fix in the server, the server stored
 * JSON.stringify(JSON.parse(text)), which writes those characters raw. The
 * stored text is then a different file with a different IPFS hash, so the
 * metadata hash in the bytecode does not resolve to it. The json column keeps
 * the text that it is given, so the escapes are simply missing in the stored
 * rows.
 *
 * What the script does, per row:
 *   1. It reads only rows that contain a non-ASCII character (byte length
 *      differs from character length) or a DEL character (U+007F). Only those
 *      rows can be affected.
 *   2. It escapes every non-ASCII UTF-16 code unit as \uXXXX (lowercase hex),
 *      as solc does. Characters outside the BMP become surrogate pairs.
 *      solc 0.8.26 and later (nlohmann::json) also escape DEL. If the text
 *      has a DEL character and the first form does not give the hash, the
 *      script tries the form with DEL escaped too. The hash check in step 4
 *      decides, so the script does not need to read the compiler version.
 *   3. It decodes the CBOR auxdata at the end of the compilation's runtime
 *      bytecode and takes the IPFS hash. This is the metadata hash of the
 *      contract itself.
 *   4. It writes the escaped text only if its IPFS hash is equal to that hash.
 *      All other rows stay unchanged and are counted by reason.
 *
 * The UPDATE has the old text in its WHERE clause, so a row that changed
 * while the script ran is not overwritten. The update_reuse_created_at trigger
 * keeps created_at.
 *
 * Idempotent and resumable: a fixed row is pure ASCII without DEL and drops
 * out of step 1. Only a row from solc 0.8.25 or earlier with a raw DEL stays
 * in step 1; it already gives its hash and is counted as alreadyMatches.
 * Use --start-after to continue after the last logged compilation id.
 *
 * Run it after deploying the server version that stores the compiler's
 * metadata text, so no new rows with the old form arrive.
 *
 * See: https://github.com/argotorg/sourcify/issues/3067
 *
 * Environment Variables Required:
 *   - POSTGRES_HOST
 *   - POSTGRES_PORT
 *   - POSTGRES_DB
 *   - POSTGRES_USER
 *   - POSTGRES_PASSWORD
 *
 * Example:
 *   node restore-compiler-metadata-text.mjs --dry-run
 *   node restore-compiler-metadata-text.mjs --batch-size=2000 --sleep-ms=50
 */

import { program } from "commander";
import dotenv from "dotenv";
import pg from "pg";
import { pathToFileURL } from "node:url";
import bytecodeUtils from "@ethereum-sourcify/bytecode-utils";
import libSourcify from "@ethereum-sourcify/lib-sourcify";
import { logger } from "./logger.js";

const { AuxdataStyle, decode } = bytecodeUtils;
const { ipfsHash } = libSourcify;
const { Pool } = pg;
dotenv.config({ path: "../.env" });

const schema = process.env.POSTGRES_SCHEMA || "public";

// The CBOR auxdata of solc is about 50 bytes plus a 2-byte length. Reading
// only the tail of the runtime bytecode keeps the transfer small.
const RUNTIME_TAIL_BYTES = 256;

let activePool = null;

const closePool = async () => {
  if (activePool) {
    try {
      await activePool.end();
      logger.info("Successfully closed database pool");
    } catch (err) {
      logger.error("Error closing pool", { error: err.message });
    }
    activePool = null;
  }
};

process.on("SIGINT", async () => {
  logger.info("Received SIGINT (Ctrl+C). Cleaning up...");
  await closePool();
  process.exit(0);
});

process.on("SIGTERM", async () => {
  logger.info("Received SIGTERM. Cleaning up...");
  await closePool();
  process.exit(0);
});

const parsePositiveInt = (value, fallback) => {
  const parsed = parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const DEL = "\u007f";

/**
 * Escapes characters as solc does: \uXXXX with lowercase hex, one escape per
 * UTF-16 code unit. solc 0.4.24 to 0.8.25 (jsoncpp) escape from U+0080;
 * solc 0.8.26 and later (nlohmann::json) escape from U+007F, so DEL too.
 * A JSON string cannot contain a raw character below 0x20, so with
 * escapeDel the text has only printable ASCII after this.
 */
export function escapeAsSolc(text, { escapeDel }) {
  return text.replace(
    escapeDel ? /[\u007f-\uffff]/g : /[\u0080-\uffff]/g,
    (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
  );
}

/**
 * Returns the IPFS hash in the CBOR auxdata at the end of the bytecode, or
 * the reason why there is none.
 */
export function getIpfsHashFromBytecodeTail(bytecodeTail) {
  let decoded;
  try {
    decoded = decode(bytecodeTail, AuxdataStyle.SOLIDITY);
  } catch {
    return { reason: "noAuxdata" };
  }
  if (decoded.ipfs) {
    return { ipfs: decoded.ipfs };
  }
  if (decoded.bzzr0 || decoded.bzzr1) {
    return { reason: "swarmHash" };
  }
  return { reason: "noIpfsHash" };
}

/**
 * Decides what to do with one stored row. Returns the escaped text when it
 * gives the IPFS hash in the bytecode, otherwise the reason to skip the row.
 */
export function checkRow(metadataText, bytecodeTail) {
  if (!bytecodeTail) {
    return { reason: "noBytecode" };
  }
  const fromBytecode = getIpfsHashFromBytecodeTail(bytecodeTail);
  if (!fromBytecode.ipfs) {
    return { reason: fromBytecode.reason };
  }
  if (ipfsHash(metadataText) === fromBytecode.ipfs) {
    return { reason: "alreadyMatches" };
  }
  const forms = [escapeAsSolc(metadataText, { escapeDel: false })];
  if (metadataText.includes(DEL)) {
    forms.push(escapeAsSolc(metadataText, { escapeDel: true }));
  }
  const escapedText = forms.find(
    (form) => ipfsHash(form) === fromBytecode.ipfs,
  );
  if (escapedText === undefined) {
    return { reason: "noMatchAfterEscape" };
  }
  return { escapedText };
}

program
  .description(
    "Restore the compiler's exact metadata text in compiled_contracts_metadata.\n" +
      "Rewrites a row only if the escaped text gives the IPFS metadata hash at the\n" +
      "end of the runtime bytecode. Idempotent and resumable.\n\n" +
      "Logging level can be configured via NODE_LOG_LEVEL (default: 'info').",
  )
  .option(
    "-b, --batch-size <number>",
    "Number of compiled_contracts_metadata rows to scan per batch",
    (v) => parsePositiveInt(v, 2000),
    2000,
  )
  .option(
    "-s, --sleep-ms <number>",
    "Milliseconds to sleep between batches",
    (v) => {
      const n = parseInt(v, 10);
      return Number.isFinite(n) && n >= 0 ? n : 50;
    },
    50,
  )
  .option(
    "--start-after <uuid>",
    "Continue after this compilation id (the lastCompilationId of a log line)",
    "00000000-0000-0000-0000-000000000000",
  )
  .option("--dry-run", "Scan and count the outcomes, but do not write", false)
  .action(async (options) => {
    activePool = new Pool({
      host: process.env.POSTGRES_HOST,
      port: process.env.POSTGRES_PORT,
      database: process.env.POSTGRES_DB,
      user: process.env.POSTGRES_USER,
      password: process.env.POSTGRES_PASSWORD,
      keepAlive: true,
    });

    logger.info("Starting the restore of the compiler's metadata text", {
      batchSize: options.batchSize,
      sleepMs: options.sleepMs,
      startAfter: options.startAfter,
      dryRun: options.dryRun,
    });

    const counts = {
      scannedRows: 0,
      candidateRows: 0,
      fixed: 0,
      changedDuringRun: 0,
      alreadyMatches: 0,
      noMatchAfterEscape: 0,
      swarmHash: 0,
      noIpfsHash: 0,
      noAuxdata: 0,
      noBytecode: 0,
    };
    let cursor = options.startAfter;
    const startTime = Date.now();

    for (;;) {
      const batchStart = Date.now();

      // The window uses only the primary key index; no metadata is read here
      const windowResult = await activePool.query(
        `SELECT count(*) AS rows, max(compilation_id::text) AS last_id
         FROM (SELECT compilation_id
               FROM ${schema}.compiled_contracts_metadata
               WHERE compilation_id > $1
               ORDER BY compilation_id
               LIMIT $2) w`,
        [cursor, options.batchSize],
      );
      const windowRows = parseInt(windowResult.rows[0].rows, 10);
      if (windowRows === 0) {
        break;
      }
      const lastId = windowResult.rows[0].last_id;

      const candidates = await activePool.query(
        `SELECT ccm.compilation_id,
                ccm.metadata::text AS metadata_text,
                substring(c.code FROM greatest(1, octet_length(c.code) - $3 + 1))
                  AS runtime_tail
         FROM ${schema}.compiled_contracts_metadata ccm
         JOIN ${schema}.compiled_contracts cc ON cc.id = ccm.compilation_id
         LEFT JOIN ${schema}.code c ON c.code_hash = cc.runtime_code_hash
         WHERE ccm.compilation_id > $1
           AND ccm.compilation_id <= $2
           AND cc.language = 'solidity'
           AND (octet_length(ccm.metadata::text) <> char_length(ccm.metadata::text)
                OR strpos(ccm.metadata::text, chr(127)) > 0)`,
        [cursor, lastId, RUNTIME_TAIL_BYTES],
      );

      const ids = [];
      const newTexts = [];
      const oldTexts = [];
      for (const row of candidates.rows) {
        const tail = row.runtime_tail
          ? "0x" + row.runtime_tail.toString("hex")
          : null;
        const result = checkRow(row.metadata_text, tail);
        if (result.escapedText) {
          ids.push(row.compilation_id);
          newTexts.push(result.escapedText);
          oldTexts.push(row.metadata_text);
        } else {
          counts[result.reason] += 1;
        }
      }

      let updatedRows = 0;
      if (ids.length > 0 && !options.dryRun) {
        const updateResult = await activePool.query(
          `UPDATE ${schema}.compiled_contracts_metadata ccm
           SET metadata = u.new_text::json
           FROM unnest($1::uuid[], $2::text[], $3::text[])
             AS u(compilation_id, new_text, old_text)
           WHERE ccm.compilation_id = u.compilation_id
             AND ccm.metadata::text = u.old_text`,
          [ids, newTexts, oldTexts],
        );
        updatedRows = updateResult.rowCount;
      } else if (options.dryRun) {
        updatedRows = ids.length;
      }

      counts.scannedRows += windowRows;
      counts.candidateRows += candidates.rows.length;
      counts.fixed += updatedRows;
      counts.changedDuringRun += ids.length - updatedRows;
      cursor = lastId;

      logger.info(options.dryRun ? "[dry-run] Batch checked" : "Batch done", {
        lastCompilationId: cursor,
        windowRows,
        candidateRows: candidates.rows.length,
        fixedInBatch: updatedRows,
        batchMs: Date.now() - batchStart,
        ...counts,
      });

      if (options.sleepMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, options.sleepMs));
      }
    }

    logger.info(options.dryRun ? "[dry-run] Finished" : "Finished", {
      ...counts,
      elapsedMinutes: Math.round((Date.now() - startTime) / 60000),
    });

    await closePool();
  });

// Run the command only when the file is executed, so tests can import the
// helper functions.
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  program.parseAsync().catch(async (err) => {
    logger.error("Fatal error", { error: err.message, stack: err.stack });
    await closePool();
    process.exit(1);
  });
}
