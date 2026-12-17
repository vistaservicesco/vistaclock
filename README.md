# Vista Services Co. clock

Review build for clock in / clock out. One page. A worker enters one of the registered 4-digit PINs and a PO number or job name, then taps CLOCK IN or CLOCK OUT.

## Run

```bash
npm install
npm test
npm start
```

`npm start` listens on `0.0.0.0:8080` unless `PORT` or `HOST` is set. `npm run build` packs static assets into `src/static-assets.js`, then applies `migrations/` when `DATABASE_URL` is set (and skips migrate when it is not).

## Grok Build app

`cursor-app.json` asks Grok Build for managed Postgres and for secrets named `WORKER_PINS` and `EXPORT_TOKEN`. The app does not contain values for those secrets. On the hosted app, Grok Build sets `DATABASE_URL`. You set `WORKER_PINS` (comma-separated 4-digit PINs) and `EXPORT_TOKEN` when the app asks for them.

A hosted process (`NODE_ENV=production` or `CURSOR_APP_ID`) refuses to start without `DATABASE_URL`. It does not fall back to a file.

## Storage

Each clock action appends one row. The app never updates or deletes rows. A trigger rejects `UPDATE` and `DELETE` on `entries`.

- Hosted and any run with `DATABASE_URL`: Postgres table `entries`, created from `migrations/`.
- Local runs without `DATABASE_URL`: `data/entries.jsonl` (or `DATA_FILE`). That file is for local tests. It is not the hosted store.

## Export

`GET /api/entries?since=<entry id or ISO-8601 time>`

Header: `Authorization: Bearer <EXPORT_TOKEN>`

`EXPORT_TOKEN` is read from the environment. It is not in this repo. If it is unset, the route returns 503. A missing or wrong token returns 401.

A normal response:

```json
{
  "entries": [
    {
      "id": "entry uuid",
      "worker": { "value": "4321", "kind": "pin" },
      "po": "TEST-001",
      "action": "IN",
      "timestamp": "2026-12-10T22:45:01.123+00:00",
      "chicagoTime": "2026-12-10T16:45:01.123-06:00",
      "userAgent": "..."
    }
  ]
}
```

`kind` is always `pin`. `timestamp` is the server instant in UTC with a numeric offset. `chicagoTime` is that same instant in America/Chicago. Entries are in append order.

`since` as an entry id returns rows after that id. `since` as an ISO-8601 time (must contain `T`) returns rows after that instant. An unknown id returns 400.

If more than 5000 rows match, the body is `{ "entries": [ ...5000 ], "truncated": true }`. Call again with `since` set to the last returned id.

## Guards

- PIN: required, exactly 4 digits, and must match `WORKER_PINS`.
- PO number / job name: required, trimmed, at most 60 characters.
- Clock posts: 30 per IP per minute (429 after that). Unknown PIN attempts: 10 per IP per minute.
- Request body: 2 KB.

## Page

`/` is the only clock page. `robots.txt` disallows all crawlers, and responses send `X-Robots-Tag: noindex, nofollow`.
