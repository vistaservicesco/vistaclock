import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { migrate } from "../scripts/migrate.mjs";
import { createApp } from "../src/app.js";
import { hoursBetween } from "../src/hours.js";
import { extractPoCodesFromDir } from "../src/po-import.js";
import { openStore } from "../src/store.js";
import { formatTimes } from "../src/time.js";

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/;

async function start(options = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "vista-clock-"));
  const store = await openStore({ DATA_FILE: path.join(dir, "store.json") });
  const exportToken = randomBytes(32).toString("hex");
  const adminPassword = options.adminPassword || "admin-secret";
  const app = createApp({
    store,
    exportToken,
    adminPassword,
    jobCostingLogsDir: options.jobCostingLogsDir || "",
    clockLimit: options.clockLimit || { windowMs: 60_000, max: 30 },
    clockPinFailLimit: options.clockPinFailLimit,
    exportLimit: options.exportLimit,
    exportAuthFailLimit: options.exportAuthFailLimit,
    now: options.now,
  });
  await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
  const { port } = app.address();
  return {
    base: `http://127.0.0.1:${port}`,
    exportToken,
    adminPassword,
    store,
    dir,
    async stop() {
      await new Promise((resolve) => app.close(resolve));
      await store.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function adminHeaders(password) {
  return { authorization: `Bearer ${password}`, "content-type": "application/json" };
}

async function seedWorkerAndPo(ctx, { name = "Alex", pin = "4321", po = "PO-100" } = {}) {
  const headers = await adminHeaders(ctx.adminPassword);
  const worker = await fetch(`${ctx.base}/api/admin/workers`, {
    method: "POST",
    headers,
    body: JSON.stringify({ name, pin }),
  });
  assert.equal(worker.status, 201);
  const poRes = await fetch(`${ctx.base}/api/admin/pos`, {
    method: "POST",
    headers,
    body: JSON.stringify({ code: po }),
  });
  assert.equal(poRes.status, 201);
  return { pin, po, name };
}

async function clock(base, body) {
  return fetch(`${base}/api/clock`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "vista-test" },
    body: JSON.stringify(body),
  });
}

test("formats UTC and America/Chicago with numeric offsets", () => {
  const times = formatTimes(new Date("2026-12-10T22:45:01.123Z"));
  assert.equal(times.timestamp, "2026-12-10T22:45:01.123+00:00");
  assert.equal(times.chicagoTime, "2026-12-10T16:45:01.123-06:00");
  assert.match(times.timestamp, ISO);
  assert.match(times.chicagoTime, ISO);
});

test("hoursBetween rounds to four decimal places", () => {
  assert.equal(
    hoursBetween(new Date("2026-12-10T14:00:00.000Z"), new Date("2026-12-10T22:30:00.000Z")),
    8.5,
  );
});

test("clock page uses a PIN keypad and PO dropdown", async () => {
  const ctx = await start();
  try {
    const page = await fetch(ctx.base + "/");
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /noindex, nofollow/);
    assert.match(html, /Vista Services Co\./);
    assert.match(html, /id="keypad"/);
    assert.match(html, /id="po"/);
    assert.match(html, /id="clock-in"[^>]*disabled/);
    assert.match(html, /id="clock-out"[^>]*disabled/);
    assert.doesNotMatch(html, /Name or 4-digit PIN/);
    assert.doesNotMatch(html, /TEST SITE|QR|job=/i);

    const admin = await fetch(ctx.base + "/admin");
    assert.equal(admin.status, 200);
    assert.match(await admin.text(), /Currently clocked in/);

    const robots = await fetch(ctx.base + "/robots.txt");
    assert.equal(await robots.text(), "User-agent: *\nDisallow: /\n");
  } finally {
    await ctx.stop();
  }
});

test("PIN clock-in opens a shift and clock-out closes the same row with hours", async () => {
  let current = new Date("2026-12-10T14:00:00.000Z");
  const ctx = await start({ now: () => current });
  try {
    const seeded = await seedWorkerAndPo(ctx);
    const unknown = await clock(ctx.base, { pin: "9999", po: seeded.po, action: "IN" });
    assert.equal(unknown.status, 400);
    assert.deepEqual(await unknown.json(), { error: "Unable to complete this clock action" });

    const missingPo = await clock(ctx.base, { pin: seeded.pin, action: "IN" });
    assert.equal(missingPo.status, 400);

    const clockIn = await clock(ctx.base, { pin: seeded.pin, po: seeded.po, action: "IN" });
    assert.equal(clockIn.status, 201);
    const inBody = await clockIn.json();
    assert.equal(inBody.entry.worker.name, "Alex");
    assert.equal(inBody.entry.po, "PO-100");
    assert.equal(inBody.entry.open, true);
    assert.equal(inBody.entry.clockOut, null);
    assert.equal(inBody.entry.hours, null);
    assert.match(inBody.entry.clockIn.timestamp, ISO);

    const duplicate = await clock(ctx.base, { pin: seeded.pin, po: seeded.po, action: "IN" });
    assert.equal(duplicate.status, 400);
    assert.deepEqual(await duplicate.json(), { error: "Unable to complete this clock action" });

    const open = await fetch(`${ctx.base}/api/admin/open-shifts`, {
      headers: await adminHeaders(ctx.adminPassword),
    });
    assert.equal(open.status, 200);
    const openBody = await open.json();
    assert.equal(openBody.shifts.length, 1);
    assert.equal(openBody.shifts[0].id, inBody.entry.id);

    current = new Date("2026-12-10T22:30:00.000Z");
    const clockOut = await clock(ctx.base, { pin: seeded.pin, action: "OUT" });
    assert.equal(clockOut.status, 200);
    const outBody = await clockOut.json();
    assert.equal(outBody.entry.id, inBody.entry.id);
    assert.equal(outBody.entry.open, false);
    assert.equal(outBody.entry.hours, 8.5);
    assert.match(outBody.entry.clockOut.timestamp, ISO);

    const exported = await fetch(`${ctx.base}/api/entries`, {
      headers: { authorization: `Bearer ${ctx.exportToken}` },
    });
    assert.equal(exported.status, 200);
    const payload = await exported.json();
    assert.equal(payload.entries.length, 1);
    assert.equal(payload.entries[0].hours, 8.5);
    assert.equal(payload.entries[0].po, "PO-100");
  } finally {
    await ctx.stop();
  }
});

test("admin can add workers, reset PINs, and manage PO numbers", async () => {
  const ctx = await start();
  try {
    const headers = await adminHeaders(ctx.adminPassword);
    const created = await fetch(`${ctx.base}/api/admin/workers`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Blake", pin: "1111" }),
    });
    assert.equal(created.status, 201);
    const worker = (await created.json()).worker;
    assert.equal(worker.name, "Blake");
    assert.equal(worker.pinSet, true);
    assert.equal(worker.pin, undefined);

    const reset = await fetch(`${ctx.base}/api/admin/workers/${worker.id}/pin`, {
      method: "POST",
      headers,
      body: JSON.stringify({ pin: "2222" }),
    });
    assert.equal(reset.status, 200);

    const po = await fetch(`${ctx.base}/api/admin/pos`, {
      method: "POST",
      headers,
      body: JSON.stringify({ code: "JOB-9", label: "Shop" }),
    });
    assert.equal(po.status, 201);

    const publicPos = await fetch(`${ctx.base}/api/pos`);
    assert.equal(publicPos.status, 200);
    const list = await publicPos.json();
    assert.equal(list.purchaseOrders.some((row) => row.code === "JOB-9"), true);

    const clockIn = await clock(ctx.base, { pin: "2222", po: "JOB-9", action: "IN" });
    assert.equal(clockIn.status, 201);
  } finally {
    await ctx.stop();
  }
});

test("import reads PO numbers from a job-costing logs folder", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "vista-logs-"));
  try {
    await writeFile(path.join(dir, "jobs.csv"), "po,name\nPO-5501,North\nPO-5502,South\n", "utf8");
    const codes = await extractPoCodesFromDir(dir);
    assert.deepEqual(codes, ["PO-5501", "PO-5502"]);

    const ctx = await start({ jobCostingLogsDir: dir });
    try {
      const imported = await fetch(`${ctx.base}/api/admin/pos/import`, {
        method: "POST",
        headers: await adminHeaders(ctx.adminPassword),
        body: "{}",
      });
      assert.equal(imported.status, 200);
      const body = await imported.json();
      assert.equal(body.imported, 2);
    } finally {
      await ctx.stop();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("rate limit blocks extra clock posts from one IP", async () => {
  const ctx = await start({ clockLimit: { windowMs: 60_000, max: 2 } });
  try {
    const seeded = await seedWorkerAndPo(ctx, { pin: "3333" });
    const first = await clock(ctx.base, { pin: seeded.pin, po: seeded.po, action: "IN" });
    const second = await clock(ctx.base, { pin: seeded.pin, action: "OUT" });
    const third = await clock(ctx.base, { pin: seeded.pin, po: seeded.po, action: "IN" });
    assert.equal(first.status, 201);
    assert.equal(second.status, 200);
    assert.equal(third.status, 429);
  } finally {
    await ctx.stop();
  }
});

test("forged X-Forwarded-For does not bypass the clock rate limit", async () => {
  const ctx = await start({ clockLimit: { windowMs: 60_000, max: 1 } });
  try {
    const seeded = await seedWorkerAndPo(ctx, { pin: "4444" });
    const first = await fetch(`${ctx.base}/api/clock`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.10",
      },
      body: JSON.stringify({ pin: seeded.pin, po: seeded.po, action: "IN" }),
    });
    const second = await fetch(`${ctx.base}/api/clock`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": "203.0.113.11",
      },
      body: JSON.stringify({ pin: seeded.pin, action: "OUT" }),
    });
    assert.equal(first.status, 201);
    assert.equal(second.status, 429);
  } finally {
    await ctx.stop();
  }
});

test("failed PIN attempts are locked out without revealing whether the PIN exists", async () => {
  const ctx = await start({
    clockLimit: { windowMs: 60_000, max: 100 },
    clockPinFailLimit: { windowMs: 15 * 60_000, max: 3 },
  });
  try {
    await seedWorkerAndPo(ctx, { pin: "7777" });
    const first = await clock(ctx.base, { pin: "0000", po: "PO-100", action: "IN" });
    const second = await clock(ctx.base, { pin: "0001", po: "PO-100", action: "IN" });
    const third = await clock(ctx.base, { pin: "0002", po: "PO-100", action: "IN" });
    const fourth = await clock(ctx.base, { pin: "0003", po: "PO-100", action: "IN" });
    assert.equal(first.status, 400);
    assert.deepEqual(await first.json(), { error: "Unable to complete this clock action" });
    assert.equal(second.status, 400);
    assert.equal(third.status, 400);
    assert.equal(fourth.status, 429);

    const idleOut = await clock(ctx.base, { pin: "7777", action: "OUT" });
    assert.equal(idleOut.status, 429);
  } finally {
    await ctx.stop();
  }
});

test("failed export auth attempts are rate limited", async () => {
  const ctx = await start({
    exportLimit: { windowMs: 60_000, max: 100 },
    exportAuthFailLimit: { windowMs: 60_000, max: 2 },
  });
  try {
    const first = await fetch(`${ctx.base}/api/entries`, {
      headers: { authorization: "Bearer wrong-one" },
    });
    const second = await fetch(`${ctx.base}/api/entries`, {
      headers: { authorization: "Bearer wrong-two" },
    });
    const third = await fetch(`${ctx.base}/api/entries`, {
      headers: { authorization: "Bearer wrong-three" },
    });
    assert.equal(first.status, 401);
    assert.equal(second.status, 401);
    assert.equal(third.status, 429);
  } finally {
    await ctx.stop();
  }
});

test("a hosted app does not fall back to a file when DATABASE_URL is missing", async () => {
  await assert.rejects(() => openStore({ NODE_ENV: "production" }), /DATABASE_URL is required/);
  await assert.rejects(() => openStore({ CURSOR_APP_ID: "app_test" }), /DATABASE_URL is required/);
});

test("migrate does nothing until DATABASE_URL is provided", async () => {
  assert.deepEqual(await migrate({}), { applied: [], skipped: true });
});

test("export stays closed when EXPORT_TOKEN is unset", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "vista-clock-"));
  const store = await openStore({ DATA_FILE: path.join(dir, "store.json") });
  const app = createApp({ store, exportToken: "", adminPassword: "x" });
  await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${app.address().port}/api/entries`);
    assert.equal(response.status, 503);
  } finally {
    await new Promise((resolve) => app.close(resolve));
    await store.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("shifts survive a new store on the same file", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "vista-clock-"));
  const file = path.join(dir, "store.json");
  try {
    const first = await openStore({ DATA_FILE: file });
    await first.createWorker({ name: "Casey", pin: "5555" });
    await first.addPurchaseOrder({ code: "PO-77" });
    const times = formatTimes(new Date("2026-12-10T18:00:00.000Z"));
    await first.clockIn({
      pin: "5555",
      po: "PO-77",
      clockIn: times,
      userAgent: "restart",
    });
    await first.close();
    const second = await openStore({ DATA_FILE: file });
    const open = await second.listOpenShifts();
    assert.equal(open.length, 1);
    assert.equal(open[0].po, "PO-77");
    await second.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
