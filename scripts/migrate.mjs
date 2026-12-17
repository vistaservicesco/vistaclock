import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { migrationFiles } from "../src/static-assets.js";

function clientConfig(connectionString) {
  const local = /localhost|127\.0\.0\.1/.test(connectionString);
  return {
    connectionString,
    // Verify the database certificate on hosted Postgres. Local URLs stay plain.
    ssl: local ? undefined : { rejectUnauthorized: true },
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
  const files = migrationFiles.slice().sort((a, b) => a.name.localeCompare(b.name));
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
      if (done.has(file.name)) continue;
      await client.query("BEGIN");
      try {
        await client.query(file.sql);
        await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file.name]);
        await client.query("COMMIT");
        applied.push(file.name);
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
