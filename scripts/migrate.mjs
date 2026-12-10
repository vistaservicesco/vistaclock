import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function clientConfig(connectionString) {
  const local = /localhost|127\.0\.0\.1/.test(connectionString);
  return {
    connectionString,
    ssl: local ? undefined : { rejectUnauthorized: false },
  };
}

function safeMessage(err) {
  const message = String(err?.message || "migrate failed");
  if (/postgres(ql)?:\/\//i.test(message)) return "migrate failed";
  return message;
}

export async function migrate(env = process.env) {
  const url = env.DATABASE_URL?.trim() ?? "";
  if (!url) return { applied: [], skipped: true };
  const dir = path.join(root, "migrations");
  const files = (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort();
  const direct = env.DATABASE_URL_UNPOOLED?.trim() || url;
  const client = new pg.Client(clientConfig(direct));
  await client.connect();
  try {
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
    );
    const done = new Set((await client.query("SELECT name FROM schema_migrations")).rows.map((row) => row.name));
    const applied = [];
    for (const file of files) {
      if (done.has(file)) continue;
      const sql = await readFile(path.join(dir, file), "utf8");
      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
        await client.query("COMMIT");
        applied.push(file);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
    return { applied, skipped: false };
  } finally {
    await client.end();
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  migrate()
    .then((result) => {
      if (result.skipped) console.log("migrate: DATABASE_URL is not set, skipping");
      else console.log(`migrate: applied ${result.applied.length}`);
    })
    .catch((err) => {
      console.error(safeMessage(err));
      process.exit(1);
    });
}
