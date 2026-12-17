import path from "node:path";
import { fileURLToPath } from "node:url";
import { createApp } from "./app.js";
import { openStore } from "./store.js";

let store;
try {
  store = await openStore(process.env);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
if (store.kind !== "postgres") {
  console.warn("DATABASE_URL is not set. Local data is in a file. The hosted app uses Postgres only.");
}
const app = createApp({
  store,
  exportToken: process.env.EXPORT_TOKEN || "",
  adminPassword: process.env.ADMIN_PASSWORD || "",
  jobCostingLogsDir: process.env.JOB_COSTING_LOGS_DIR || "",
});

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

// Vercel/serverless imports this module and uses the exported server.
// `npm start` runs this file directly and must listen.
if (isMain || !process.env.VERCEL) {
  const port = Number(process.env.PORT || 8080);
  const host = process.env.HOST || "0.0.0.0";
  app.listen(port, host, () => {
    console.log(`vista-clock listening on ${host}:${port} store=${store.kind}`);
  });
}

export default app;
