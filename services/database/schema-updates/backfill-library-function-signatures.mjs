/**
 * Backfills the function signatures of verified Solidity libraries.
 *
 * Until the fix for https://github.com/argotorg/sourcify/issues/3123, Sourcify
 * took function selectors from the `abi` output. For libraries the `abi` does
 * not match the selectors that the bytecode dispatches on:
 *   - library selectors use Solidity type names (`add(L.S)`), the `abi` uses tuples
 *   - solc leaves state-changing and storage-parameter library functions out of the `abi`
 *   - ethers rejects enum, contract and function types in the `abi`
 * So the stored function signatures of a library are often wrong or missing.
 *
 * For each library compilation (compiled runtime code starts with the call
 * guard `PUSH20 <zero address> ADDRESS`), the script compiles the stored
 * sources again with only `evm.methodIdentifiers` selected. That output needs
 * no code generation, so it is fast. Then it compares the result with the
 * stored function signatures:
 *   - missing functions: insert into `signatures` and `compiled_contracts_signatures`
 *   - stored functions that the library does not dispatch on: delete the link
 *     in `compiled_contracts_signatures` (the shared `signatures` row stays)
 * Events and errors are not touched.
 *
 * Limit: the call guard exists since solc 0.4.20. Older libraries are not found.
 *
 * Safety checks, a compilation is skipped (never written) when:
 *   - the compilation fails or the contract is not in the output
 *   - a selector of methodIdentifiers is not in the runtime code
 *   - a selector does not equal keccak256(signature)[0:4]
 *   - methodIdentifiers is empty but functions are stored (needs a manual look)
 *
 * The script is idempotent: inserts use ON CONFLICT DO NOTHING and deletes only
 * remove links that are still wrong. A full new run is always safe. To resume:
 *   - from the database: --start-after=<resumeAfter of the last "Progress" log>.
 *     resumeAfter is the highest id up to which every compilation has finished.
 *   - from a file or the database: --skip-report=<report of the earlier run>
 *     skips the compilations that the earlier run finished.
 * If a write fails, the compilation gets the status "apply_failed" and the run
 * continues. On Ctrl+C the script finishes the running compilations, closes the
 * output files and stops.
 *
 * Input, one of:
 *   - the database in ../.env (default). Libraries are found with the index on
 *     compiled_contracts_runtime_code_prefixes.
 *   - --input=<file.jsonl>: one compilation per line, with the fields
 *     id, version, compiler, language, name, fullyQualifiedName, settings,
 *     runtimeCode (hex), sources ({path: content}), storedFunctionHashes (hex keccak256)
 *
 * Output:
 *   - --report=<file.jsonl>: one line per compilation with its status and changes
 *   - --sql-out=<file.sql>: the changes as one SQL transaction, to review and apply by hand
 *   - --apply: write the changes to the database in ../.env, one transaction per compilation
 *   Without --apply the script does not write to the database.
 *
 * Run from the monorepo after `npx lerna run build`: it uses @ethereum-sourcify/compilers.
 * The compilers are downloaded to --solc-repo and --soljson-repo when missing.
 *
 * Environment Variables Required (not with --input, unless --apply):
 *   - POSTGRES_HOST, POSTGRES_PORT, POSTGRES_DB, POSTGRES_USER, POSTGRES_PASSWORD
 *
 * Example:
 *   node backfill-library-function-signatures.mjs --report=report.jsonl --sql-out=changes.sql
 *   node backfill-library-function-signatures.mjs --apply --concurrency=6
 */

import { program } from "commander";
import dotenv from "dotenv";
import pg from "pg";
import fs from "fs";
import readline from "readline";
import { createRequire } from "module";
import { id as keccak256str } from "ethers";
import { logger } from "./logger.js";

const require = createRequire(import.meta.url);
const { useSolidityCompiler } = require("@ethereum-sourcify/compilers");

const { Pool } = pg;
dotenv.config({ path: "../.env" });

program
  .option(
    "--input <file>",
    "read compilations from a JSONL file instead of the database",
  )
  .option("--report <file>", "write one JSONL line per compilation")
  .option("--sql-out <file>", "write the changes as SQL")
  .option("--apply", "write the changes to the database", false)
  .option("--concurrency <n>", "parallel compilations", "4")
  .option(
    "--batch-size <n>",
    "compilations read from the database per batch",
    "200",
  )
  .option("--limit <n>", "stop after this many compilations")
  .option(
    "--start-after <id>",
    "database input only: skip compilation ids up to and including this one",
  )
  .option(
    "--skip-report <file>",
    "skip the compilations that are in this report of an earlier run",
  )
  .option(
    "--solc-repo <dir>",
    "directory for native solc binaries",
    "/tmp/solc-bin/linux-amd64",
  )
  .option(
    "--soljson-repo <dir>",
    "directory for soljson builds",
    "/tmp/solc-bin/soljson",
  )
  .option("--compile-timeout-ms <n>", "timeout of one compilation", "300000")
  .parse();
const opts = program.opts();

const positiveInt = (name, value) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    console.error(`--${name} must be a positive integer, got ${value}`);
    process.exit(1);
  }
  return n;
};
const concurrency = positiveInt("concurrency", opts.concurrency);
const batchSize = positiveInt("batch-size", opts.batchSize);
const compileTimeoutMs = positiveInt(
  "compile-timeout-ms",
  opts.compileTimeoutMs,
);
const limit = opts.limit ? positiveInt("limit", opts.limit) : Infinity;
if (opts.startAfter && opts.input) {
  // A file is not sorted by id, so "after" has no meaning there
  console.error(
    "--start-after works only with database input, use --skip-report",
  );
  process.exit(1);
}

const schema = process.env.POSTGRES_SCHEMA || "public";
const CALL_GUARD = "73" + "00".repeat(20) + "30";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

let pool = null;
const getPool = () => {
  if (!pool) {
    pool = new Pool({
      host: process.env.POSTGRES_HOST,
      port: parseInt(process.env.POSTGRES_PORT || "5432"),
      database: process.env.POSTGRES_DB,
      user: process.env.POSTGRES_USER,
      password: process.env.POSTGRES_PASSWORD,
      max: concurrency + 1,
    });
  }
  return pool;
};

// ---------- input ----------

async function* readFromFile(file) {
  const rl = readline.createInterface({
    input: fs.createReadStream(file),
    crlfDelay: Infinity,
  });
  for await (const line of rl) {
    if (line.trim()) yield JSON.parse(line);
  }
}

async function* readFromDatabase(batchSize, startAfter) {
  const db = getPool();
  const lo = Buffer.from(CALL_GUARD, "hex");
  const hi = Buffer.from("73" + "00".repeat(20) + "31", "hex");
  const { rows: idRows } = await db.query(
    `SELECT compilation_id FROM ${schema}.compiled_contracts_runtime_code_prefixes
     WHERE runtime_code_prefix >= $1 AND runtime_code_prefix < $2
       AND compilation_id > $3
     ORDER BY compilation_id`,
    [lo, hi, startAfter || "00000000-0000-0000-0000-000000000000"],
  );
  const ids = idRows.map((r) => r.compilation_id);
  logger.info("Found library compilations", { count: ids.length });

  for (let i = 0; i < ids.length; i += batchSize) {
    const batch = ids.slice(i, i + batchSize);
    const [details, sources, links] = await Promise.all([
      db.query(
        `SELECT cc.id, cc.version, cc.compiler, cc.language, cc.name,
           cc.fully_qualified_name, cc.compiler_settings, encode(c.code, 'hex') AS runtime_code
         FROM ${schema}.compiled_contracts cc
         JOIN ${schema}.code c ON c.code_hash = cc.runtime_code_hash
         WHERE cc.id = ANY($1)`,
        [batch],
      ),
      db.query(
        `SELECT ccs.compilation_id, ccs.path, s.content
         FROM ${schema}.compiled_contracts_sources ccs
         JOIN ${schema}.sources s ON s.source_hash = ccs.source_hash
         WHERE ccs.compilation_id = ANY($1)`,
        [batch],
      ),
      db.query(
        `SELECT compilation_id, encode(signature_hash_32, 'hex') AS hash
         FROM ${schema}.compiled_contracts_signatures
         WHERE signature_type = 'function' AND compilation_id = ANY($1)`,
        [batch],
      ),
    ]);
    const sourcesBy = new Map();
    for (const s of sources.rows) {
      if (!sourcesBy.has(s.compilation_id)) sourcesBy.set(s.compilation_id, {});
      sourcesBy.get(s.compilation_id)[s.path] = s.content;
    }
    const linksBy = new Map();
    for (const l of links.rows) {
      if (!linksBy.has(l.compilation_id)) linksBy.set(l.compilation_id, []);
      linksBy.get(l.compilation_id).push(l.hash);
    }
    const byId = new Map(details.rows.map((r) => [r.id, r]));
    for (const id of batch) {
      const r = byId.get(id);
      if (!r) continue;
      yield {
        id: r.id,
        version: r.version,
        compiler: r.compiler,
        language: r.language,
        name: r.name,
        fullyQualifiedName: r.fully_qualified_name,
        settings: r.compiler_settings,
        runtimeCode: r.runtime_code,
        sources: sourcesBy.get(id) || {},
        storedFunctionHashes: linksBy.get(id) || [],
      };
    }
  }
}

// ---------- compute ----------

// A selector with leading zero bytes can be pushed with a shorter PUSH
function selectorInCode(code, selector) {
  let bytes = Buffer.from(selector, "hex");
  while (bytes.length > 1 && bytes[0] === 0) bytes = bytes.subarray(1);
  const push = Buffer.concat([Buffer.from([0x5f + bytes.length]), bytes]);
  return code.indexOf(push) !== -1;
}

async function computeChanges(c) {
  const base = {
    id: c.id,
    version: c.version,
    fullyQualifiedName: c.fullyQualifiedName,
  };
  if (!UUID.test(c.id)) {
    return { ...base, status: "skipped_invalid_id" };
  }
  if (c.compiler !== "solc" || c.language?.toLowerCase() !== "solidity") {
    return { ...base, status: "skipped_not_solc" };
  }
  if (!c.runtimeCode.startsWith(CALL_GUARD)) {
    return { ...base, status: "skipped_not_library" };
  }

  const sep = c.fullyQualifiedName.lastIndexOf(":");
  const path = c.fullyQualifiedName.slice(0, sep);
  const name = c.fullyQualifiedName.slice(sep + 1);
  const { outputSelection, ...settings } = c.settings || {};
  const input = {
    language: "Solidity",
    sources: Object.fromEntries(
      Object.entries(c.sources).map(([p, content]) => [p, { content }]),
    ),
    settings: {
      ...settings,
      // A selection of only the target file makes solc fail on some projects
      // with import cycles ("Undeclared identifier"). The wildcard costs ~2%.
      outputSelection: { "*": { "*": ["evm.methodIdentifiers"] } },
    },
  };

  let output;
  try {
    output = await useSolidityCompiler(
      opts.solcRepo,
      opts.soljsonRepo,
      c.version,
      input,
      false,
      compileTimeoutMs,
    );
  } catch (e) {
    // useSolidityCompiler throws a CompilerError with the solc errors in e.errors
    const details = (e.errors || [])
      .filter((err) => err.severity === "error")
      .map((err) => err.formattedMessage || err.message);
    return {
      ...base,
      status: "compile_failed",
      error: [String(e.message || e), ...details].join("\n").slice(0, 1000),
    };
  }
  const methodIdentifiers =
    output.contracts?.[path]?.[name]?.evm?.methodIdentifiers;
  if (!methodIdentifiers) {
    return { ...base, status: "no_method_identifiers" };
  }

  const code = Buffer.from(c.runtimeCode, "hex");
  const desired = new Map(); // hash32 hex (no 0x) -> signature
  for (const [signature, selector] of Object.entries(methodIdentifiers)) {
    const hash = keccak256str(signature).slice(2);
    const sel = selector.toLowerCase().replace(/^0x/, "");
    if (hash.slice(0, 8) !== sel) {
      return {
        ...base,
        status: "selector_mismatch",
        error: `${signature} ${sel}`,
      };
    }
    if (!selectorInCode(code, sel)) {
      return {
        ...base,
        status: "selector_not_in_code",
        error: `${signature} ${sel}`,
      };
    }
    desired.set(hash, signature);
  }

  const stored = new Set(
    c.storedFunctionHashes.map((h) => h.toLowerCase().replace(/^0x/, "")),
  );
  if (desired.size === 0 && stored.size > 0) {
    return {
      ...base,
      status: "needs_review_empty_method_identifiers",
      stored: [...stored],
    };
  }
  const add = [...desired]
    .filter(([h]) => !stored.has(h))
    .map(([hash, signature]) => ({ hash, signature }));
  const remove = [...stored].filter((h) => !desired.has(h));
  return {
    ...base,
    status: add.length || remove.length ? "changed" : "unchanged",
    functions: desired.size,
    add,
    remove,
  };
}

// ---------- output ----------

const sqlBytea = (hex) => `'\\x${hex}'::bytea`;
const sqlText = (s) => `'${s.replace(/'/g, "''")}'`;

// A source path is user input: a line break would end the SQL comment
const sqlComment = (s) => s.replace(/[\x00-\x1f\x7f\u2028\u2029]/g, "?");

function toSql(r) {
  // r.id is checked against UUID in computeChanges
  const out = [`-- ${r.id} ${sqlComment(r.fullyQualifiedName)}`];
  if (r.add.length) {
    out.push(
      `INSERT INTO ${schema}.signatures (signature_hash_32, signature) VALUES\n` +
        r.add
          .map((a) => `  (${sqlBytea(a.hash)}, ${sqlText(a.signature)})`)
          .join(",\n") +
        `\nON CONFLICT (signature_hash_32) DO NOTHING;`,
    );
    out.push(
      `INSERT INTO ${schema}.compiled_contracts_signatures (compilation_id, signature_hash_32, signature_type) VALUES\n` +
        r.add
          .map((a) => `  ('${r.id}', ${sqlBytea(a.hash)}, 'function')`)
          .join(",\n") +
        `\nON CONFLICT ON CONSTRAINT compiled_contracts_signatures_pseudo_pkey DO NOTHING;`,
    );
  }
  if (r.remove.length) {
    out.push(
      `DELETE FROM ${schema}.compiled_contracts_signatures\n` +
        `WHERE compilation_id = '${r.id}' AND signature_type = 'function'\n` +
        `  AND signature_hash_32 IN (${r.remove.map(sqlBytea).join(", ")});`,
    );
  }
  return out.join("\n");
}

async function apply(r) {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    if (r.add.length) {
      await client.query(
        `INSERT INTO ${schema}.signatures (signature_hash_32, signature)
         SELECT decode(h, 'hex'), s FROM unnest($1::text[], $2::text[]) AS t(h, s)
         ON CONFLICT (signature_hash_32) DO NOTHING`,
        [r.add.map((a) => a.hash), r.add.map((a) => a.signature)],
      );
      await client.query(
        `INSERT INTO ${schema}.compiled_contracts_signatures (compilation_id, signature_hash_32, signature_type)
         SELECT $1, decode(h, 'hex'), 'function' FROM unnest($2::text[]) AS t(h)
         ON CONFLICT ON CONSTRAINT compiled_contracts_signatures_pseudo_pkey DO NOTHING`,
        [r.id, r.add.map((a) => a.hash)],
      );
    }
    if (r.remove.length) {
      await client.query(
        `DELETE FROM ${schema}.compiled_contracts_signatures
         WHERE compilation_id = $1 AND signature_type = 'function'
           AND signature_hash_32 = ANY(SELECT decode(h, 'hex') FROM unnest($2::text[]) AS t(h))`,
        [r.id, r.remove],
      );
    }
    await client.query("COMMIT");
  } catch (e) {
    // A failed ROLLBACK must not hide the first error
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

// ---------- main ----------

let stopRequested = false;
const requestStop = (signal) => {
  if (stopRequested) return;
  stopRequested = true;
  logger.info(`Received ${signal}. Finishing the running compilations...`);
};
process.on("SIGINT", () => requestStop("SIGINT"));
process.on("SIGTERM", () => requestStop("SIGTERM"));

async function readSkipIds(file) {
  const ids = new Set();
  for await (const r of readFromFile(file)) ids.add(r.id);
  logger.info("Skipping compilations of an earlier report", {
    count: ids.size,
  });
  return ids;
}

async function main() {
  const skip = opts.skipReport ? await readSkipIds(opts.skipReport) : new Set();
  const source = opts.input
    ? readFromFile(opts.input)
    : readFromDatabase(batchSize, opts.startAfter);
  const report = opts.report ? fs.createWriteStream(opts.report) : null;
  const sqlOut = opts.sqlOut ? fs.createWriteStream(opts.sqlOut) : null;
  if (sqlOut)
    sqlOut.write(
      "-- Generated by backfill-library-function-signatures.mjs\nBEGIN;\n\n",
    );

  const counts = {};
  let added = 0;
  let removed = 0;
  let seen = 0;
  const running = new Set();

  // The safe resume point: every compilation up to it has finished. Only
  // meaningful for database input, which is sorted by id.
  const started = [];
  const finished = new Set();
  let resumeAfter = opts.startAfter || null;
  const advanceResumePoint = () => {
    while (started.length && finished.has(started[0])) {
      resumeAfter = started.shift();
      finished.delete(resumeAfter);
    }
  };

  // handle() never rejects: every outcome is a status in the report
  const handle = async (c) => {
    let r;
    try {
      r = await computeChanges(c);
      if (r.status === "changed") {
        if (opts.apply) await apply(r);
        // Count and write only after a successful apply
        added += r.add.length;
        removed += r.remove.length;
        if (sqlOut) sqlOut.write(toSql(r) + "\n\n");
      }
    } catch (e) {
      r = {
        id: c.id,
        fullyQualifiedName: c.fullyQualifiedName,
        status: r?.status === "changed" ? "apply_failed" : "failed",
        error: String(e?.message || e).slice(0, 1000),
      };
    }
    counts[r.status] = (counts[r.status] || 0) + 1;
    if (
      ![
        "changed",
        "unchanged",
        "skipped_not_solc",
        "skipped_not_library",
      ].includes(r.status)
    ) {
      logger.warn("Compilation skipped", {
        id: r.id,
        status: r.status,
        error: r.error,
      });
    }
    if (report) report.write(JSON.stringify(r) + "\n");
  };

  const handled = new Set();
  try {
    for await (const c of source) {
      if (stopRequested) break;
      if (skip.has(c.id)) continue;
      // An export (for example from a BigQuery mirror) can repeat a compilation
      if (handled.has(c.id)) continue;
      handled.add(c.id);
      if (seen >= limit) break;
      seen++;
      started.push(c.id);
      const p = handle(c).finally(() => {
        running.delete(p);
        finished.add(c.id);
        advanceResumePoint();
      });
      running.add(p);
      if (running.size >= concurrency) await Promise.race(running);
      if (seen % 100 === 0)
        logger.info("Progress", {
          seen,
          resumeAfter: opts.input ? undefined : resumeAfter,
          counts,
        });
    }
  } finally {
    // Also when reading the input fails: finish what runs, close the files
    await Promise.all(running);
    if (sqlOut) {
      // Each compilation's statements are complete, so COMMIT is safe here
      sqlOut.write("COMMIT;\n");
      await new Promise((res) => sqlOut.end(res));
    }
    if (report) await new Promise((res) => report.end(res));
  }
  logger.info(stopRequested ? "Stopped" : "Done", {
    seen,
    counts,
    linksAdded: added,
    linksRemoved: removed,
    applied: opts.apply,
    resumeAfter: opts.input ? undefined : resumeAfter,
  });
}

main()
  .catch((e) => {
    logger.error("Backfill failed", { error: e.message });
    process.exitCode = 1;
  })
  .finally(async () => {
    if (pool) await pool.end();
  });
