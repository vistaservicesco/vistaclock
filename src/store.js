import { randomUUID } from "node:crypto";
import { open as openFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";

const LIST_CAP = 5001;

function httpError(status, publicMessage) {
  const err = new Error(publicMessage);
  err.status = status;
  err.publicMessage = publicMessage;
  return err;
}

function toPublic(row) {
  return {
    id: row.id,
    worker: { value: row.worker_value, kind: row.worker_kind },
    po: row.po,
    action: row.action,
    timestamp: row.timestamp_iso,
    chicagoTime: row.chicago_time,
    userAgent: row.user_agent,
  };
}

async function ensureSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS entries (
      seq BIGSERIAL PRIMARY KEY,
      id TEXT NOT NULL UNIQUE,
      worker_value TEXT NOT NULL,
      worker_kind TEXT NOT NULL,
      po TEXT NOT NULL,
      action TEXT NOT NULL,
      server_time TIMESTAMPTZ NOT NULL,
      timestamp_iso TEXT NOT NULL,
      chicago_time TEXT NOT NULL,
      user_agent TEXT NOT NULL
    )
  `);
  await pool.query(`
    CREATE OR REPLACE FUNCTION entries_append_only() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'entries are append-only';
    END;
    $$ LANGUAGE plpgsql
  `);
  await pool.query("DROP TRIGGER IF EXISTS entries_no_update ON entries");
  await pool.query(`
    CREATE TRIGGER entries_no_update
    BEFORE UPDATE OR DELETE ON entries
    FOR EACH ROW EXECUTE FUNCTION entries_append_only()
  `);
}

async function openPostgres(connectionString) {
  const local = /localhost|127\.0\.0\.1/.test(connectionString);
  const pool = new pg.Pool({
    connectionString,
    max: 5,
    ssl: local ? undefined : { rejectUnauthorized: false },
  });
  await ensureSchema(pool);
  return {
    kind: "postgres",
    async append(entry) {
      const id = randomUUID();
      const result = await pool.query(
        `INSERT INTO entries
          (id, worker_value, worker_kind, po, action, server_time, timestamp_iso, chicago_time, user_agent)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         RETURNING seq, id, worker_value, worker_kind, po, action, timestamp_iso, chicago_time, user_agent`,
        [
          id,
          entry.workerValue,
          entry.workerKind,
          entry.po,
          entry.action,
          entry.serverTime,
          entry.timestamp,
          entry.chicagoTime,
          entry.userAgent,
        ],
      );
      return toPublic(result.rows[0]);
    },
    async list({ sinceId, sinceTime } = {}) {
      if (sinceId) {
        const found = await pool.query("SELECT 1 FROM entries WHERE id = $1", [sinceId]);
        if (found.rowCount === 0) throw httpError(400, "unknown since");
      }
      const result = await pool.query(
        `SELECT seq, id, worker_value, worker_kind, po, action, timestamp_iso, chicago_time, user_agent
         FROM entries
         WHERE ($1::text IS NULL OR seq > (SELECT seq FROM entries WHERE id = $1))
           AND ($2::timestamptz IS NULL OR server_time > $2)
         ORDER BY seq ASC
         LIMIT $3`,
        [sinceId ?? null, sinceTime ?? null, LIST_CAP],
      );
      return result.rows.map(toPublic);
    },
    async close() {
      await pool.end();
    },
  };
}

async function openJsonl(file) {
  await mkdir(path.dirname(file), { recursive: true });
  let chain = Promise.resolve();
  function lock(fn) {
    const run = chain.then(fn, fn);
    chain = run.then(
      () => {},
      () => {},
    );
    return run;
  }
  async function load() {
    let text = "";
    try {
      text = await readFile(file, "utf8");
    } catch (err) {
      if (err.code === "ENOENT") return [];
      throw err;
    }
    if (!text.trim()) return [];
    return text
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line));
  }
  return {
    kind: "file",
    file,
    async append(entry) {
      return lock(async () => {
        const rows = await load();
        const seq = rows.length ? rows[rows.length - 1].seq + 1 : 1;
        const row = {
          seq,
          id: randomUUID(),
          worker_value: entry.workerValue,
          worker_kind: entry.workerKind,
          po: entry.po,
          action: entry.action,
          server_time: entry.serverTime.toISOString(),
          timestamp_iso: entry.timestamp,
          chicago_time: entry.chicagoTime,
          user_agent: entry.userAgent,
        };
        const handle = await openFile(file, "a");
        try {
          await handle.write(JSON.stringify(row) + "\n");
          await handle.sync();
        } finally {
          await handle.close();
        }
        return toPublic(row);
      });
    },
    async list({ sinceId, sinceTime } = {}) {
      return lock(async () => {
        const rows = await load();
        let start = 0;
        if (sinceId) {
          const index = rows.findIndex((row) => row.id === sinceId);
          if (index === -1) throw httpError(400, "unknown since");
          start = index + 1;
        }
        const sinceMs = sinceTime ? sinceTime.getTime() : null;
        const selected = [];
        for (let i = start; i < rows.length && selected.length < LIST_CAP; i += 1) {
          const row = rows[i];
          if (sinceMs != null && Date.parse(row.server_time) <= sinceMs) continue;
          selected.push(toPublic(row));
        }
        return selected;
      });
    },
    async close() {},
  };
}

export async function openStore(env = process.env) {
  if (env.DATABASE_URL) {
    return openPostgres(env.DATABASE_URL);
  }
  const file = env.DATA_FILE || path.join(process.cwd(), "data", "entries.jsonl");
  return openJsonl(file);
}

export { LIST_CAP };
