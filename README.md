# Vista Services Co. clock

Clock in / clock out with a 4-digit PIN keypad. Workers pick a PO or job from a maintained dropdown. One row per shift: clock-in opens the row, clock-out stamps the end time and hours.

## Run

```bash
npm install
npm test
npm start
```

`npm start` listens on `0.0.0.0:8080` unless `PORT` or `HOST` is set. `npm run build` applies `migrations/` when `DATABASE_URL` is set, and skips when it is not.

## Pages

- `/` — worker clock screen (PIN keypad + PO dropdown)
- `/admin` — add workers, assign or reset PINs, maintain PO numbers, see who is clocked in

## Grok Build app

`cursor-app.json` asks Grok Build for managed Postgres and secrets named `EXPORT_TOKEN` and `ADMIN_PASSWORD`. The app does not contain values for those secrets. On the hosted app, Grok Build sets `DATABASE_URL`. You set the secrets when the app asks for them.

Optional: `JOB_COSTING_LOGS_DIR` points at a folder of shared job-costing logs. From admin, **Import from job-costing logs folder** pulls PO / job numbers from that folder into the dropdown list.

A hosted process (`NODE_ENV=production` or `CURSOR_APP_ID`) refuses to start without `DATABASE_URL`. It does not fall back to a file.

## Storage

- **Workers** — name + unique 4-digit PIN (admin managed)
- **Purchase orders** — codes shown in the clock dropdown (admin managed, optionally imported)
- **Shifts** — one row per shift. Clock-in writes start time with no end time. Clock-out matches the open shift for that PIN, stamps end time, and stores hours. Closed shifts and deletes are rejected by a database trigger.

Local runs without `DATABASE_URL` use `data/store.json` (or `DATA_FILE`). That file is for local tests. It is not the hosted store.

## Clock API

`POST /api/clock`

Body:

- Clock in: `{ "pin": "1234", "po": "PO-100", "action": "IN" }`
- Clock out: `{ "pin": "1234", "action": "OUT" }`

PIN must belong to a worker. Clock-in PO must be on the active list. Responses include the shift row (`clockIn`, `clockOut`, `hours`, `open`).

## Export

`GET /api/entries?since=<shift id or ISO-8601 time>`

Header: `Authorization: Bearer <EXPORT_TOKEN>`

`EXPORT_TOKEN` is read from the environment. If it is unset, the route returns 503. A missing or wrong token returns 401.

A normal response:

```json
{
  "entries": [
    {
      "id": "shift uuid",
      "worker": { "id": "worker uuid", "name": "Alex" },
      "po": "PO-100",
      "clockIn": {
        "timestamp": "2026-12-10T22:45:01.123+00:00",
        "chicagoTime": "2026-12-10T16:45:01.123-06:00"
      },
      "clockOut": {
        "timestamp": "2026-12-11T06:45:01.123+00:00",
        "chicagoTime": "2026-12-11T00:45:01.123-06:00"
      },
      "hours": 8,
      "open": false,
      "userAgent": "..."
    }
  ]
}
```

`since` as a shift id returns rows after that id. `since` as an ISO-8601 time (must contain `T`) returns rows after that clock-in instant. An unknown id returns 400.

If more than 5000 rows match, the body is `{ "entries": [ ...5000 ], "truncated": true }`. Call again with `since` set to the last returned id.

## Guards

- PIN: exactly 4 digits, must match a worker
- PO on clock-in: required, must be an active list entry, at most 60 characters
- Clock posts: 20 per IP per minute (429 after that)
- Failed PIN guesses: 5 per IP per 15 minutes (429 after that). Failed clock responses do not say whether a PIN is assigned.
- Request body: 2 KB

## Page

`robots.txt` disallows all crawlers, and responses send `X-Robots-Tag: noindex, nofollow`.
