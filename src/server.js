import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { openStore } from "./store.js";

function unavailableStore(message) {
  const err = Object.assign(new Error(message), {
    status: 503,
    publicMessage: "database unavailable",
  });
  return {
    kind: "unavailable",
    async append() {
      throw err;
    },
    async list() {
      throw err;
    },
    async close() {},
  };
}

let store;
try {
  store = await openStore(process.env);
} catch (err) {
  // Serve the clock page even when the database is not ready yet. API routes
  // that need storage return 503 instead of crashing the whole process.
  console.error(err.message);
  store = unavailableStore(err.message);
}
if (store.kind === "file") {
  console.warn("DATABASE_URL is not set. Local entries are in a file. The hosted app uses Postgres only.");
}
const app = createApp({
  store,
  exportToken: process.env.EXPORT_TOKEN || "",
  // Workers sign in with this token (ADMIN_PASSWORD) before clock entries are accepted.
  clockToken: process.env.ADMIN_PASSWORD || "",
});

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

// Hosted serverless imports this module and uses the exported server.
// `npm start` runs this file directly and must listen.
if (isMain) {
  const port = Number(process.env.PORT || 8080);
  const host = process.env.HOST || "0.0.0.0";
  app.listen(port, host, () => {
    console.log(`vista-clock listening on ${host}:${port} store=${store.kind}`);
  });
}

export default app;
