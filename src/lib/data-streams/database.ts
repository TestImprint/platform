import { Worker } from "node:worker_threads";
import { realpath, stat } from "node:fs/promises";
import { resolve, relative, isAbsolute } from "node:path";
import { Client } from "pg";
import { pinnedTarget, evaluateValues, pause } from "./core";
import type { DatabaseCheck, DataConnection, DataCheckResult } from "./types";

export function validateReadQuery(sql: string) {
  if (sql.length > 20000 || !/^\s*select\b/i.test(sql) || /;|--|\/\*|\b(?:attach|detach|pragma|load_extension|copy|into|for\s+update|for\s+share|pg_\w+|lo_import|lo_export|dblink|set_config|nextval|setval|notify)\b/i.test(sql)) throw new Error("Use one bounded SELECT without comments, side effects, server-file functions or locking clauses. Bind values as parameters.");
}
async function sqlitePath(path: string) {
  const root = await realpath(resolve(process.env.DATA_ASSERTION_ROOT || "var/test-databases"));
  const candidate = await realpath(resolve(root, path));
  const rel = relative(root, candidate);
  if (!rel || isAbsolute(rel) || rel.startsWith("..") || !(await stat(candidate)).isFile()) throw new Error("Choose a database file inside DATA_ASSERTION_ROOT.");
  const app = process.env.DATABASE_URL;
  if (app?.startsWith("file:")) {
    const appPath = resolve("prisma", app.slice(5));
    if (candidate === await realpath(appPath).catch(() => appPath)) throw new Error("The platform's own database cannot be an assertion target.");
  }
  return candidate;
}
export async function queryDatabase(config: DataConnection, sql: string, parameters: (string | number | boolean | null)[], signal: AbortSignal): Promise<Record<string, unknown>[]> {
  validateReadQuery(sql); signal.throwIfAborted();
  const query = `SELECT * FROM (${sql}) AS testimprint_observation LIMIT 101`;
  if (config.driver === "sqlite") {
    const path = await sqlitePath(config.path);
    return new Promise((done, reject) => {
      const worker = new Worker(`const {parentPort,workerData}=require('node:worker_threads');try{const {DatabaseSync}=require('node:sqlite');const db=new DatabaseSync(workerData.path,{readOnly:true,enableLoadExtension:false});try{db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000; PRAGMA hard_heap_limit=67108864');const rows=db.prepare(workerData.sql).all(...workerData.params);if(Buffer.byteLength(JSON.stringify(rows))>1048576)throw Error('budget');parentPort.postMessage({rows:rows.map(row=>Object.fromEntries(Object.entries(row).map(([key,value])=>[key,typeof value==='bigint'?value.toString():value])))});}finally{db.close();}}catch{parentPort.postMessage({error:'Read-only SQLite query failed. Check the saved query, schema and parameters.'});}`, { eval: true, workerData: { path, sql: query, params: parameters.map((value) => typeof value === "boolean" ? Number(value) : value) }, resourceLimits: { maxOldGenerationSizeMb: 128 } });
      let finished = false;
      const finish = (error?: Error, rows?: Record<string, unknown>[]) => { if (finished) return; finished = true; clearTimeout(timer); signal.removeEventListener("abort", abort); void worker.terminate(); if (error) reject(error); else done(rows!); };
      const abort = () => finish(new Error("Database query cancelled."));
      const timer = setTimeout(() => finish(new Error("Database query exceeded five seconds.")), 5000);
      signal.addEventListener("abort", abort, { once: true });
      worker.once("message", (value: { error?: string; rows?: Record<string, unknown>[] }) => value.error ? finish(new Error(value.error)) : finish(undefined, value.rows));
      worker.once("error", () => finish(new Error("The database query worker failed.")));
      worker.once("exit", (code) => { if (!finished && code !== 0) finish(new Error("The database query worker exited unexpectedly.")); });
    });
  }
  const source = new URL(config.url);
  if (source.search || !["postgres:", "postgresql:"].includes(source.protocol)) throw new Error("Use a PostgreSQL connection URL.");
  const endpoint = await pinnedTarget(`https://${source.host}/`, ["https:"]);
  const client = new Client({ host: endpoint.address, port: Number(source.port || 5432), user: decodeURIComponent(source.username), password: decodeURIComponent(source.password), database: decodeURIComponent(source.pathname.slice(1)), ssl: config.tls ? { rejectUnauthorized: true, servername: endpoint.hostname } : false, connectionTimeoutMillis: 5000, statement_timeout: 5000, query_timeout: 6000 });
  const abort = () => { void client.end(); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    await client.connect(); signal.throwIfAborted(); await client.query("BEGIN READ ONLY");
    const result = await client.query(query, parameters); await client.query("ROLLBACK");
    for (const field of result.fields) if (field.dataTypeID === 20) for (const row of result.rows) { const value = Number(row[field.name]); if (typeof row[field.name] === "string" && Number.isSafeInteger(value)) row[field.name] = value; }
    return result.rows as Record<string, unknown>[];
  } finally { signal.removeEventListener("abort", abort); await client.end().catch(() => {}); }
}
export async function executeDatabaseCheck(check: DatabaseCheck, config: DataConnection, signal: AbortSignal): Promise<DataCheckResult> {
  const started = Date.now(); let attempts = 0;
  while (true) {
    const rows = await queryDatabase(config, check.sql, check.parameters, signal); attempts++;
    if (rows.length > 100) throw new Error("Database observation exceeded 100 rows. Use an aggregate or a narrower query.");
    const observations = evaluateValues(check.assertions, { rows });
    if (observations.every((item) => item.passed)) return { status: "passed", attempts, observations, rowCount: rows.length, durationMs: Date.now() - started };
    if (Date.now() - started >= check.waitMs) return { status: "failed", attempts, observations, rowCount: rows.length, durationMs: Date.now() - started };
    await pause(Math.min(check.intervalMs, check.waitMs - (Date.now() - started)), signal);
  }
}
