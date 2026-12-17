import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { migrate } from "../scripts/migrate.mjs";
import { createApp } from "../src/app.js";
import { openStore } from "../src/store.js";
import { formatTimes } from "../src/time.js";

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}[+-]\d{2}:\d{2}$/;

async function start(options = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "vista-clock-"));
  const store = await openStore({ DATA_FILE: path.join(dir, "entries.jsonl") });
  const exportToken = randomBytes(32).toString("hex");
  const workerPins = options.workerPins === undefined ? ["4321", "1111", "2222", "3333"] : options.workerPins;
  const app = createApp({
    store,
    exportToken,
    workerPins,
    clockLimit: options.clockLimit || { windowMs: 60_000, max: 30 },
    clockAuthFailLimit: options.clockAuthFailLimit,
    exportLimit: options.exportLimit,
    exportAuthFailLimit: options.exportAuthFailLimit,
    now: options.now,
  });
  await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
  const { port } = app.address();
  return {
    base: `http://127.0.0.1:${port}`,
    exportToken,
    workerPins,
    dir,
    async stop() {
      await new Promise((resolve) => app.close(resolve));
      await store.close();
      await rm(dir, { recursive: true, force: true });
    },
  };
}

async function clock(base, body, headers = {}) {
  return fetch(`${base}/api/clock`, {
    method: "POST",
    headers: { "content-type": "application/json", "user-agent": "vista-test", ...headers },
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

test("clock in and clock out with PIN, reject a missing PO, and export with the token", async () => {
  const ctx = await start();
  try {
    const page = await fetch(ctx.base + "/");
    const html = await page.text();
    assert.equal(page.status, 200);
    assert.match(html, /noindex, nofollow/);
    assert.match(html, /Vista Services Co\./);
    assert.match(html, /4-digit PIN/);
    assert.match(html, /inputmode="numeric"/);
    assert.doesNotMatch(html, /vista-logo|brand-mark/);
    assert.doesNotMatch(html, /Admin unlock|Sign-in token|mode-name|Name or/i);
    assert.match(html, /PO number/);
    assert.match(html, /id="clock-in"[^>]*disabled/);
    assert.match(html, /id="clock-out"[^>]*disabled/);
    assert.doesNotMatch(html, /TEST SITE|QR|job=/i);

    const icon = await fetch(ctx.base + "/apple-touch-icon.png");
    assert.equal(icon.status, 200);
    assert.match(icon.headers.get("content-type") || "", /image\/png/);

    const robots = await fetch(ctx.base + "/robots.txt");
    assert.equal(await robots.text(), "User-agent: *\nDisallow: /\n");
    assert.match(robots.headers.get("x-robots-tag"), /noindex/);

    const missing = await clock(ctx.base, { worker: "4321", action: "IN" });
    assert.equal(missing.status, 400);
    assert.deepEqual(await missing.json(), { error: "PO number is required" });

    const blankPo = await clock(ctx.base, { worker: "4321", po: "   ", action: "IN" });
    assert.equal(blankPo.status, 400);

    const longPo = await clock(ctx.base, { worker: "4321", po: "1".repeat(61), action: "IN" });
    assert.equal(longPo.status, 400);

    const lettersPo = await clock(ctx.base, { worker: "4321", po: "JOB-1", action: "IN" });
    assert.equal(lettersPo.status, 400);
    assert.equal((await lettersPo.json()).error, "PO number must be digits only");

    const nameRejected = await clock(ctx.base, { worker: "TEST", po: "1001", action: "IN" });
    assert.equal(nameRejected.status, 400);
    assert.equal((await nameRejected.json()).error, "PIN must be exactly 4 digits");

    const shortPin = await clock(ctx.base, { worker: "123", po: "1001", action: "IN" });
    assert.equal(shortPin.status, 400);
    assert.equal((await shortPin.json()).error, "PIN must be exactly 4 digits");

    const unknownPin = await clock(ctx.base, { worker: "9999", po: "1001", action: "IN" });
    assert.equal(unknownPin.status, 401);
    assert.deepEqual(await unknownPin.json(), { error: "unauthorized" });

    const clockIn = await clock(ctx.base, { worker: "  4321  ", po: "  1001  ", action: "IN" });
    assert.equal(clockIn.status, 201);
    const inBody = await clockIn.json();
    assert.equal(inBody.entry.worker.value, "4321");
    assert.equal(inBody.entry.worker.kind, "pin");
    assert.equal(inBody.entry.po, "1001");
    assert.equal(inBody.entry.action, "IN");
    assert.match(inBody.entry.timestamp, ISO);
    assert.match(inBody.entry.chicagoTime, ISO);
    assert.equal(inBody.entry.userAgent, "vista-test");

    const clockOut = await clock(ctx.base, { worker: "4321", po: "1001", action: "OUT" });
    assert.equal(clockOut.status, 201);
    const outBody = await clockOut.json();
    assert.equal(outBody.entry.worker.kind, "pin");
    assert.equal(outBody.entry.action, "OUT");
    assert.equal(outBody.entry.po, "1001");

    const open = await fetch(ctx.base + "/api/entries");
    assert.equal(open.status, 401);
    assert.deepEqual(await open.json(), { error: "unauthorized" });

    const wrong = await fetch(ctx.base + "/api/entries", {
      headers: { authorization: "Bearer not-the-token" },
    });
    assert.equal(wrong.status, 401);

    const exported = await fetch(ctx.base + "/api/entries", {
      headers: { authorization: `Bearer ${ctx.exportToken}` },
    });
    assert.equal(exported.status, 200);
    const payload = await exported.json();
    assert.equal(payload.entries.length, 2);
    assert.deepEqual(
      payload.entries.map((entry) => ({
        worker: entry.worker,
        po: entry.po,
        action: entry.action,
      })),
      [
        { worker: { value: "4321", kind: "pin" }, po: "1001", action: "IN" },
        { worker: { value: "4321", kind: "pin" }, po: "1001", action: "OUT" },
      ],
    );
    assert.equal(Object.keys(payload).join(","), "entries");

    const afterFirst = await fetch(`${ctx.base}/api/entries?since=${encodeURIComponent(inBody.entry.id)}`, {
      headers: { authorization: `Bearer ${ctx.exportToken}` },
    });
    const rest = await afterFirst.json();
    assert.deepEqual(
      rest.entries.map((entry) => entry.action),
      ["OUT"],
    );

    const unknown = await fetch(`${ctx.base}/api/entries?since=does-not-exist`, {
      headers: { authorization: `Bearer ${ctx.exportToken}` },
    });
    assert.equal(unknown.status, 400);

    const removed = await fetch(ctx.base + "/api/entries", { method: "DELETE" });
    assert.equal(removed.status, 405);
  } finally {
    await ctx.stop();
  }
});

test("a 4-digit PIN is stored as a pin and any other digit length is rejected", async () => {
  const ctx = await start();
  try {
    const bad = await clock(ctx.base, { worker: "12345", po: "1001", action: "IN" });
    assert.equal(bad.status, 400);
    const good = await clock(ctx.base, { worker: "4321", po: "4004", action: "OUT" });
    assert.equal(good.status, 201);
    assert.deepEqual((await good.json()).entry.worker, { value: "4321", kind: "pin" });
  } finally {
    await ctx.stop();
  }
});

test("clock stays closed when WORKER_PINS is unset", async () => {
  const ctx = await start({ workerPins: [] });
  try {
    const response = await clock(ctx.base, { worker: "4321", po: "1001", action: "IN" });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "worker PINs are not configured" });
  } finally {
    await ctx.stop();
  }
});

test("failed PIN attempts are rate limited", async () => {
  const ctx = await start({
    clockLimit: { windowMs: 60_000, max: 100 },
    clockAuthFailLimit: { windowMs: 60_000, max: 2 },
  });
  try {
    const first = await clock(ctx.base, { worker: "9999", po: "1001", action: "IN" });
    const second = await clock(ctx.base, { worker: "8888", po: "1001", action: "IN" });
    const third = await clock(ctx.base, { worker: "7777", po: "1001", action: "IN" });
    assert.equal(first.status, 401);
    assert.equal(second.status, 401);
    assert.equal(third.status, 429);
  } finally {
    await ctx.stop();
  }
});

test("entries survive a new store on the same file", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "vista-clock-"));
  const file = path.join(dir, "entries.jsonl");
  try {
    const first = await openStore({ DATA_FILE: file });
    await first.append({
      workerValue: "4321",
      workerKind: "pin",
      po: "1001",
      action: "IN",
      serverTime: new Date("2026-12-10T18:00:00.000Z"),
      timestamp: "2026-12-10T18:00:00.000+00:00",
      chicagoTime: "2026-12-10T12:00:00.000-06:00",
      userAgent: "restart",
    });
    await first.close();
    const second = await openStore({ DATA_FILE: file });
    const entries = await second.list();
    assert.equal(entries.length, 1);
    assert.equal(entries[0].po, "1001");
    await second.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("rate limit blocks extra clock posts from one IP", async () => {
  const ctx = await start({ clockLimit: { windowMs: 60_000, max: 2 } });
  try {
    const first = await clock(ctx.base, { worker: "4321", po: "1001", action: "IN" });
    const second = await clock(ctx.base, { worker: "4321", po: "1001", action: "OUT" });
    const third = await clock(ctx.base, { worker: "4321", po: "1001", action: "IN" });
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.equal(third.status, 429);
  } finally {
    await ctx.stop();
  }
});

test("locally forged X-Forwarded-For does not bypass the clock rate limit", async () => {
  const ctx = await start({ clockLimit: { windowMs: 60_000, max: 1 } });
  try {
    const first = await clock(
      ctx.base,
      { worker: "4321", po: "1001", action: "IN" },
      { "x-forwarded-for": "203.0.113.10" },
    );
    const second = await clock(
      ctx.base,
      { worker: "4321", po: "1001", action: "OUT" },
      { "x-forwarded-for": "203.0.113.11" },
    );
    assert.equal(first.status, 201);
    assert.equal(second.status, 429);
  } finally {
    await ctx.stop();
  }
});

test("hosted rate limits key off the platform-forwarded client address", async () => {
  const previous = {
    NODE_ENV: process.env.NODE_ENV,
    CURSOR_APP_ID: process.env.CURSOR_APP_ID,
  };
  process.env.NODE_ENV = "production";
  process.env.CURSOR_APP_ID = "app_test";
  try {
    const ctx = await start({ clockLimit: { windowMs: 60_000, max: 1 } });
    try {
      const first = await clock(
        ctx.base,
        { worker: "4321", po: "1001", action: "IN" },
        { "x-forwarded-for": "203.0.113.10" },
      );
      const second = await clock(
        ctx.base,
        { worker: "4321", po: "1001", action: "OUT" },
        { "x-forwarded-for": "203.0.113.11" },
      );
      assert.equal(first.status, 201);
      assert.equal(second.status, 201);
    } finally {
      await ctx.stop();
    }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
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

test("hosted start without DATABASE_URL still serves the clock page", async () => {
  const previous = {
    NODE_ENV: process.env.NODE_ENV,
    CURSOR_APP_ID: process.env.CURSOR_APP_ID,
    DATABASE_URL: process.env.DATABASE_URL,
    PORT: process.env.PORT,
  };
  process.env.NODE_ENV = "production";
  process.env.CURSOR_APP_ID = "app_test";
  delete process.env.DATABASE_URL;
  process.env.PORT = "0";
  try {
    const mod = await import(`../src/server.js?hosted=${Date.now()}`);
    const app = mod.default;
    await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = app.address();
      const page = await fetch(`http://127.0.0.1:${port}/`);
      assert.equal(page.status, 200);
      assert.match(await page.text(), /Vista Services Co\./);
      const css = await fetch(`http://127.0.0.1:${port}/app.css`);
      assert.equal(css.status, 200);
      const clockPost = await fetch(`http://127.0.0.1:${port}/api/clock`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ worker: "4321", po: "1001", action: "IN" }),
      });
      // No WORKER_PINS in this process env → 503 before storage is touched.
      assert.equal(clockPost.status, 503);
    } finally {
      await new Promise((resolve) => app.close(resolve));
    }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("migrate does nothing until DATABASE_URL is provided", async () => {
  assert.deepEqual(await migrate({}), { applied: [], skipped: true });
});

test("export stays closed when EXPORT_TOKEN is unset", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "vista-clock-"));
  const store = await openStore({ DATA_FILE: path.join(dir, "entries.jsonl") });
  const app = createApp({ store, exportToken: "" });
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
