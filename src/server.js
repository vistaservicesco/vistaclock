import { createApp } from "./app.js";
import { openStore } from "./store.js";

const store = await openStore(process.env);
if (store.kind !== "postgres") {
  console.warn("DATABASE_URL is not set. Entries are in a local file and will not survive a new deploy.");
}
const app = createApp({
  store,
  exportToken: process.env.EXPORT_TOKEN || "",
});
const port = Number(process.env.PORT || 8080);
const host = process.env.HOST || "0.0.0.0";

app.listen(port, host, () => {
  console.log(`vista-clock listening on ${host}:${port} store=${store.kind}`);
});
