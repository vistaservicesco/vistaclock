# Vista Services Co. clock

Review build for clock in / clock out. One page, no login. A worker enters a name or a 4-digit PIN and a PO number or job name, then taps CLOCK IN or CLOCK OUT.

## Run

```bash
npm install
npm test
EXPORT_TOKEN=... DATABASE_URL=postgres://... npm start
```

`npm start` listens on `0.0.0.0:8080` unless `PORT` or `HOST` is set.

## Storage

Each clock action appends one row. The app never updates or deletes rows. On Postgres, a trigger rejects `UPDATE` and `DELETE` on `entries`.

- When `DATABASE_URL` is set, rows go to that Postgres database, table `entries`. This is the store that survives a process restart and a new deploy.
- When `DATABASE_URL` is unset, rows append to `data/entries.jsonl` (or `DATA_FILE`). That file survives a restart of the same process on the same disk. It does not survive a fresh deploy.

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
      "worker": { "value": "TEST", "kind": "name" },
      "po": "TEST-001",
      "action": "IN",
      "timestamp": "2026-12-10T22:45:01.123+00:00",
      "chicagoTime": "2026-12-10T16:45:01.123-06:00",
      "userAgent": "..."
    }
  ]
}
```

`kind` is `name` or `pin`. `timestamp` is the server instant in UTC with a numeric offset. `chicagoTime` is that same instant in America/Chicago. Entries are in append order.

`since` as an entry id returns rows after that id. `since` as an ISO-8601 time (must contain `T`) returns rows after that instant. An unknown id returns 400.

If more than 5000 rows match, the body is `{ "entries": [ ...5000 ], "truncated": true }`. Call again with `since` set to the last returned id.

## Guards

- Name: required, trimmed, at most 80 characters. An all-digit value must be exactly 4 digits and is stored as a PIN.
- PO number / job name: required, trimmed, at most 60 characters.
- Clock posts: 30 per IP per minute (429 after that).
- Request body: 2 KB.

## Page

`/` is the only clock page. `robots.txt` disallows all crawlers, and responses send `X-Robots-Tag: noindex, nofollow`.
