import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { hoursBetween } from "./hours.js";
import { extractPoCodesFromDir } from "./po-import.js";
import { migrate } from "../scripts/migrate.mjs";

const LIST_CAP = 5001;

function httpError(status, publicMessage) {
  const err = new Error(publicMessage);
  err.status = status;
  err.publicMessage = publicMessage;
  return err;
}

function toPublicShift(row) {
  return {
    id: row.id,
    worker: { id: row.worker_id, name: row.worker_name },
    po: row.po,
    clockIn: {
      timestamp: row.clock_in_timestamp,
      chicagoTime: row.clock_in_chicago,
    },
    clockOut: row.clock_out_at
      ? {
          timestamp: row.clock_out_timestamp,
          chicagoTime: row.clock_out_chicago,
        }
      : null,
    hours: row.hours == null ? null : Number(row.hours),
    open: row.clock_out_at == null,
    userAgent: row.user_agent,
  };
}

function toPublicWorker(row) {
  return {
    id: row.id,
    name: row.name,
    pinSet: Boolean(row.pin),
    createdAt: row.created_at instanceof Date ? row.created_at.toISOString() : row.created_at,
  };
}

function toPublicPo(row) {
  return {
    id: row.id,
    code: row.code,
    label: row.label || "",
    source: row.source || "manual",
    active: row.active !== false,
  };
}

export function isHosted(env) {
  return env.NODE_ENV === "production" || Boolean(env.CURSOR_APP_ID);
}

async function openPostgres(connectionString) {
  const local = /localhost|127\.0\.0\.1/.test(connectionString);
  const pool = new pg.Pool({
    connectionString,
    max: 5,
    ssl: local ? undefined : { rejectUnauthorized: false },
  });

  async function findWorkerByPin(pin) {
    const result = await pool.query(
      "SELECT id, name, pin, created_at FROM workers WHERE pin = $1",
      [pin],
    );
    return result.rows[0] || null;
  }

  return {
    kind: "postgres",
    async listWorkers() {
      const result = await pool.query(
        "SELECT id, name, pin, created_at FROM workers ORDER BY lower(name) ASC, created_at ASC",
      );
      return result.rows.map(toPublicWorker);
    },
    async createWorker({ name, pin }) {
      const id = randomUUID();
      try {
        const result = await pool.query(
          `INSERT INTO workers (id, name, pin)
           VALUES ($1, $2, $3)
           RETURNING id, name, pin, created_at`,
          [id, name, pin],
        );
        return toPublicWorker(result.rows[0]);
      } catch (err) {
        if (err.code === "23505") throw httpError(409, "PIN is already assigned");
        throw err;
      }
    },
    async setWorkerPin(workerId, pin) {
      try {
        const result = await pool.query(
          `UPDATE workers SET pin = $2 WHERE id = $1
           RETURNING id, name, pin, created_at`,
          [workerId, pin],
        );
        if (!result.rowCount) throw httpError(404, "worker not found");
        return toPublicWorker(result.rows[0]);
      } catch (err) {
        if (err.status) throw err;
        if (err.code === "23505") throw httpError(409, "PIN is already assigned");
        throw err;
      }
    },
    async listPurchaseOrders({ activeOnly = false } = {}) {
      const result = await pool.query(
        `SELECT id, code, label, source, active
         FROM purchase_orders
         WHERE ($1::boolean = false OR active = true)
         ORDER BY lower(code) ASC`,
        [activeOnly],
      );
      return result.rows.map(toPublicPo);
    },
    async addPurchaseOrder({ code, label = "", source = "manual" }) {
      const id = randomUUID();
      try {
        const result = await pool.query(
          `INSERT INTO purchase_orders (id, code, label, source, active)
           VALUES ($1, $2, $3, $4, true)
           ON CONFLICT (code) DO UPDATE
             SET active = true,
                 label = CASE WHEN EXCLUDED.label = '' THEN purchase_orders.label ELSE EXCLUDED.label END,
                 source = EXCLUDED.source
           RETURNING id, code, label, source, active`,
          [id, code, label, source],
        );
        return toPublicPo(result.rows[0]);
      } catch (err) {
        throw err;
      }
    },
    async importPurchaseOrdersFromDir(dir) {
      const codes = await extractPoCodesFromDir(dir);
      const added = [];
      for (const code of codes) {
        added.push(await this.addPurchaseOrder({ code, source: "import" }));
      }
      return { imported: added.length, purchaseOrders: added };
    },
    async clockIn({ pin, po, clockIn, userAgent }) {
      const worker = await findWorkerByPin(pin);
      if (!worker) throw httpError(401, "PIN not recognized");
      const poRow = await pool.query(
        "SELECT code FROM purchase_orders WHERE code = $1 AND active = true",
        [po],
      );
      if (!poRow.rowCount) throw httpError(400, "PO number / job is not on the list");
      const open = await pool.query(
        "SELECT id FROM shifts WHERE worker_id = $1 AND clock_out_at IS NULL",
        [worker.id],
      );
      if (open.rowCount) throw httpError(409, "Already clocked in");
      const id = randomUUID();
      try {
        const result = await pool.query(
          `INSERT INTO shifts
            (id, worker_id, worker_name, po, clock_in_at, clock_in_timestamp, clock_in_chicago, user_agent)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
           RETURNING seq, id, worker_id, worker_name, po,
             clock_in_at, clock_in_timestamp, clock_in_chicago,
             clock_out_at, clock_out_timestamp, clock_out_chicago, hours, user_agent`,
          [
            id,
            worker.id,
            worker.name,
            po,
            clockIn.serverTime,
            clockIn.timestamp,
            clockIn.chicagoTime,
            userAgent,
          ],
        );
        return toPublicShift(result.rows[0]);
      } catch (err) {
        if (err.code === "23505") throw httpError(409, "Already clocked in");
        throw err;
      }
    },
    async clockOut({ pin, clockOut, userAgent: _ua }) {
      const worker = await findWorkerByPin(pin);
      if (!worker) throw httpError(401, "PIN not recognized");
      const open = await pool.query(
        `SELECT seq, id, worker_id, worker_name, po,
                clock_in_at, clock_in_timestamp, clock_in_chicago,
                clock_out_at, clock_out_timestamp, clock_out_chicago, hours, user_agent
         FROM shifts
         WHERE worker_id = $1 AND clock_out_at IS NULL
         ORDER BY seq ASC
         LIMIT 1`,
        [worker.id],
      );
      if (!open.rowCount) throw httpError(409, "Not clocked in");
      const row = open.rows[0];
      const hours = hoursBetween(new Date(row.clock_in_at), clockOut.serverTime);
      const result = await pool.query(
        `UPDATE shifts
         SET clock_out_at = $2,
             clock_out_timestamp = $3,
             clock_out_chicago = $4,
             hours = $5
         WHERE id = $1 AND clock_out_at IS NULL
         RETURNING seq, id, worker_id, worker_name, po,
           clock_in_at, clock_in_timestamp, clock_in_chicago,
           clock_out_at, clock_out_timestamp, clock_out_chicago, hours, user_agent`,
        [row.id, clockOut.serverTime, clockOut.timestamp, clockOut.chicagoTime, hours],
      );
      if (!result.rowCount) throw httpError(409, "Not clocked in");
      return toPublicShift(result.rows[0]);
    },
    async listOpenShifts() {
      const result = await pool.query(
        `SELECT seq, id, worker_id, worker_name, po,
                clock_in_at, clock_in_timestamp, clock_in_chicago,
                clock_out_at, clock_out_timestamp, clock_out_chicago, hours, user_agent
         FROM shifts
         WHERE clock_out_at IS NULL
         ORDER BY clock_in_at ASC`,
      );
      return result.rows.map(toPublicShift);
    },
    async list({ sinceId, sinceTime } = {}) {
      if (sinceId) {
        const found = await pool.query("SELECT 1 FROM shifts WHERE id = $1", [sinceId]);
        if (found.rowCount === 0) throw httpError(400, "unknown since");
      }
      const result = await pool.query(
        `SELECT seq, id, worker_id, worker_name, po,
                clock_in_at, clock_in_timestamp, clock_in_chicago,
                clock_out_at, clock_out_timestamp, clock_out_chicago, hours, user_agent
         FROM shifts
         WHERE ($1::text IS NULL OR seq > (SELECT seq FROM shifts WHERE id = $1))
           AND ($2::timestamptz IS NULL OR clock_in_at > $2)
         ORDER BY seq ASC
         LIMIT $3`,
        [sinceId ?? null, sinceTime ?? null, LIST_CAP],
      );
      return result.rows.map(toPublicShift);
    },
    async close() {
      await pool.end();
    },
  };
}

async function openJsonStore(file) {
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
      if (err.code === "ENOENT") {
        return { workers: [], purchaseOrders: [], shifts: [], nextSeq: 1 };
      }
      throw err;
    }
    if (!text.trim()) return { workers: [], purchaseOrders: [], shifts: [], nextSeq: 1 };
    const data = JSON.parse(text);
    return {
      workers: data.workers || [],
      purchaseOrders: data.purchaseOrders || [],
      shifts: data.shifts || [],
      nextSeq: data.nextSeq || (data.shifts?.length ? Math.max(...data.shifts.map((s) => s.seq)) + 1 : 1),
    };
  }
  async function save(data) {
    await writeFile(file, JSON.stringify(data, null, 2) + "\n", "utf8");
  }

  return {
    kind: "file",
    file,
    async listWorkers() {
      return lock(async () => {
        const data = await load();
        return data.workers
          .slice()
          .sort((a, b) => a.name.localeCompare(b.name) || a.created_at.localeCompare(b.created_at))
          .map(toPublicWorker);
      });
    },
    async createWorker({ name, pin }) {
      return lock(async () => {
        const data = await load();
        if (data.workers.some((worker) => worker.pin === pin)) {
          throw httpError(409, "PIN is already assigned");
        }
        const row = {
          id: randomUUID(),
          name,
          pin,
          created_at: new Date().toISOString(),
        };
        data.workers.push(row);
        await save(data);
        return toPublicWorker(row);
      });
    },
    async setWorkerPin(workerId, pin) {
      return lock(async () => {
        const data = await load();
        const worker = data.workers.find((row) => row.id === workerId);
        if (!worker) throw httpError(404, "worker not found");
        if (data.workers.some((row) => row.pin === pin && row.id !== workerId)) {
          throw httpError(409, "PIN is already assigned");
        }
        worker.pin = pin;
        await save(data);
        return toPublicWorker(worker);
      });
    },
    async listPurchaseOrders({ activeOnly = false } = {}) {
      return lock(async () => {
        const data = await load();
        return data.purchaseOrders
          .filter((row) => !activeOnly || row.active !== false)
          .slice()
          .sort((a, b) => a.code.localeCompare(b.code))
          .map(toPublicPo);
      });
    },
    async addPurchaseOrder({ code, label = "", source = "manual" }) {
      return lock(async () => {
        const data = await load();
        const existing = data.purchaseOrders.find((row) => row.code === code);
        if (existing) {
          existing.active = true;
          if (label) existing.label = label;
          existing.source = source;
          await save(data);
          return toPublicPo(existing);
        }
        const row = {
          id: randomUUID(),
          code,
          label,
          source,
          active: true,
          created_at: new Date().toISOString(),
        };
        data.purchaseOrders.push(row);
        await save(data);
        return toPublicPo(row);
      });
    },
    async importPurchaseOrdersFromDir(dir) {
      const codes = await extractPoCodesFromDir(dir);
      const added = [];
      for (const code of codes) {
        added.push(await this.addPurchaseOrder({ code, source: "import" }));
      }
      return { imported: added.length, purchaseOrders: added };
    },
    async clockIn({ pin, po, clockIn, userAgent }) {
      return lock(async () => {
        const data = await load();
        const worker = data.workers.find((row) => row.pin === pin);
        if (!worker) throw httpError(401, "PIN not recognized");
        const poRow = data.purchaseOrders.find((row) => row.code === po && row.active !== false);
        if (!poRow) throw httpError(400, "PO number / job is not on the list");
        if (data.shifts.some((row) => row.worker_id === worker.id && !row.clock_out_at)) {
          throw httpError(409, "Already clocked in");
        }
        const row = {
          seq: data.nextSeq++,
          id: randomUUID(),
          worker_id: worker.id,
          worker_name: worker.name,
          po,
          clock_in_at: clockIn.serverTime.toISOString(),
          clock_in_timestamp: clockIn.timestamp,
          clock_in_chicago: clockIn.chicagoTime,
          clock_out_at: null,
          clock_out_timestamp: null,
          clock_out_chicago: null,
          hours: null,
          user_agent: userAgent,
        };
        data.shifts.push(row);
        await save(data);
        return toPublicShift(row);
      });
    },
    async clockOut({ pin, clockOut }) {
      return lock(async () => {
        const data = await load();
        const worker = data.workers.find((row) => row.pin === pin);
        if (!worker) throw httpError(401, "PIN not recognized");
        const row = data.shifts.find((shift) => shift.worker_id === worker.id && !shift.clock_out_at);
        if (!row) throw httpError(409, "Not clocked in");
        row.clock_out_at = clockOut.serverTime.toISOString();
        row.clock_out_timestamp = clockOut.timestamp;
        row.clock_out_chicago = clockOut.chicagoTime;
        row.hours = hoursBetween(new Date(row.clock_in_at), clockOut.serverTime);
        await save(data);
        return toPublicShift(row);
      });
    },
    async listOpenShifts() {
      return lock(async () => {
        const data = await load();
        return data.shifts
          .filter((row) => !row.clock_out_at)
          .slice()
          .sort((a, b) => a.clock_in_at.localeCompare(b.clock_in_at))
          .map(toPublicShift);
      });
    },
    async list({ sinceId, sinceTime } = {}) {
      return lock(async () => {
        const data = await load();
        let start = 0;
        if (sinceId) {
          const index = data.shifts.findIndex((row) => row.id === sinceId);
          if (index === -1) throw httpError(400, "unknown since");
          start = index + 1;
        }
        const sinceMs = sinceTime ? sinceTime.getTime() : null;
        const selected = [];
        for (let i = start; i < data.shifts.length && selected.length < LIST_CAP; i += 1) {
          const row = data.shifts[i];
          if (sinceMs != null && Date.parse(row.clock_in_at) <= sinceMs) continue;
          selected.push(toPublicShift(row));
        }
        return selected;
      });
    },
    async close() {},
  };
}

export async function openStore(env = process.env) {
  if (env.DATABASE_URL) {
    await migrate(env);
    return openPostgres(env.DATABASE_URL);
  }
  if (isHosted(env)) {
    throw new Error(
      "DATABASE_URL is required. The hosted app stores entries only in the Postgres database Grok Build provisions.",
    );
  }
  const file = env.DATA_FILE || path.join(process.cwd(), "data", "store.json");
  return openJsonStore(file);
}

export { LIST_CAP };
