import { timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderAdminPage, renderPage } from "./page.js";
import { formatTimes } from "./time.js";
import { parseAction, parsePin, parsePo, parseSince, parseWorkerName } from "./validate.js";

const publicRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");
const pageHtml = renderPage();
const adminHtml = renderAdminPage();
const staticFiles = {
  "/app.css": { type: "text/css; charset=utf-8", body: readFileSync(path.join(publicRoot, "app.css")) },
  "/app.js": { type: "text/javascript; charset=utf-8", body: readFileSync(path.join(publicRoot, "app.js")) },
  "/admin.js": { type: "text/javascript; charset=utf-8", body: readFileSync(path.join(publicRoot, "admin.js")) },
  "/robots.txt": { type: "text/plain; charset=utf-8", body: readFileSync(path.join(publicRoot, "robots.txt")) },
  "/fonts/montserrat-400.woff2": {
    type: "font/woff2",
    body: readFileSync(path.join(publicRoot, "fonts/montserrat-400.woff2")),
  },
  "/fonts/montserrat-700.woff2": {
    type: "font/woff2",
    body: readFileSync(path.join(publicRoot, "fonts/montserrat-700.woff2")),
  },
};

const BODY_LIMIT = 2048;
const EXPORT_CAP = 5000;

function clientIp(req) {
  // Use the TCP peer only. X-Forwarded-For is visitor-controlled and must not
  // key rate limits, or a client can rotate values and bypass them.
  return req.socket.remoteAddress || "unknown";
}

function userAgent(req) {
  const value = req.headers["user-agent"];
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001F\u007F]/g, "").slice(0, 400);
}

function createLimiter({ windowMs, max }) {
  const hits = new Map();
  function prune(now) {
    if (hits.size <= 5000) return;
    for (const [id, stamps] of hits) {
      if (stamps.every((stamp) => now - stamp >= windowMs)) hits.delete(id);
    }
  }
  function recentFor(key, now = Date.now()) {
    const recent = (hits.get(key) || []).filter((stamp) => now - stamp < windowMs);
    hits.set(key, recent);
    return recent;
  }
  const allow = (key) => {
    const now = Date.now();
    const recent = recentFor(key, now);
    if (recent.length >= max) {
      prune(now);
      return false;
    }
    recent.push(now);
    hits.set(key, recent);
    prune(now);
    return true;
  };
  allow.isLimited = (key) => recentFor(key).length >= max;
  return allow;
}

function authorized(header, token) {
  if (!token) return { configured: false, ok: false };
  const match = /^Bearer (\S+)$/.exec(typeof header === "string" ? header : "");
  const presented = Buffer.from(match ? match[1] : "");
  const expected = Buffer.from(token);
  if (presented.length !== expected.length) {
    timingSafeEqual(expected, expected);
    return { configured: true, ok: false };
  }
  return { configured: true, ok: timingSafeEqual(presented, expected) };
}

function send(res, status, body, type = "application/json; charset=utf-8", extra = {}) {
  const payload = Buffer.isBuffer(body) || typeof body === "string" ? body : JSON.stringify(body);
  const headers = {
    "content-type": type,
    "cache-control": extra.cache || "no-store",
    "x-content-type-options": "nosniff",
    "x-robots-tag": "noindex, nofollow",
    "referrer-policy": "no-referrer",
    ...extra.headers,
  };
  res.writeHead(status, headers);
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        reject(Object.assign(new Error("body too large"), { status: 413, publicMessage: "body too large" }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  let payload;
  try {
    payload = JSON.parse(raw || "");
  } catch {
    throw Object.assign(new Error("invalid JSON"), { status: 400, publicMessage: "invalid JSON" });
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw Object.assign(new Error("invalid JSON"), { status: 400, publicMessage: "invalid JSON" });
  }
  return payload;
}

const CLOCK_FAIL = "Unable to complete this clock action";

export function createApp({
  store,
  exportToken = "",
  adminPassword = "",
  jobCostingLogsDir = "",
  clockLimit,
  clockPinFailLimit,
  exportLimit,
  exportAuthFailLimit,
  now = () => new Date(),
}) {
  const allowClock = createLimiter(clockLimit || { windowMs: 60_000, max: 20 });
  const allowClockPinFail = createLimiter(clockPinFailLimit || { windowMs: 15 * 60_000, max: 5 });
  const allowExport = createLimiter(exportLimit || { windowMs: 60_000, max: 60 });
  const allowExportAuthFail = createLimiter(exportAuthFailLimit || { windowMs: 60_000, max: 10 });
  const allowAdminAuthFail = createLimiter({ windowMs: 60_000, max: 10 });

  function sendClockPinLock(res) {
    send(res, 429, { error: "too many requests" }, "application/json; charset=utf-8", {
      headers: { "retry-after": "900" },
    });
  }

  function sendClockFailure(res, ip, { pinFailed = false } = {}) {
    if (pinFailed) {
      if (!allowClockPinFail(ip)) {
        sendClockPinLock(res);
        return;
      }
    }
    // Same status and body for unknown PIN, wrong shift state, and other clock denials
    // so responses do not reveal whether a PIN is assigned.
    send(res, 400, { error: CLOCK_FAIL });
  }

  function requireAdmin(req, res) {
    const auth = authorized(req.headers.authorization, adminPassword);
    if (!auth.configured) {
      send(res, 503, { error: "admin is not configured" });
      return false;
    }
    if (!auth.ok) {
      const ip = clientIp(req);
      if (!allowAdminAuthFail(ip)) {
        send(res, 429, { error: "too many requests" }, "application/json; charset=utf-8", {
          headers: { "retry-after": "60" },
        });
        return false;
      }
      send(res, 401, { error: "unauthorized" });
      return false;
    }
    return true;
  }

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://localhost");
      const method = req.method || "GET";
      const ip = clientIp(req);

      if (method === "GET" && url.pathname === "/") {
        send(res, 200, pageHtml, "text/html; charset=utf-8");
        return;
      }

      if (method === "GET" && url.pathname === "/admin") {
        send(res, 200, adminHtml, "text/html; charset=utf-8");
        return;
      }

      const file = staticFiles[url.pathname];
      if (method === "GET" && file) {
        const cache = url.pathname.startsWith("/fonts/") ? "public, max-age=86400" : "no-store";
        send(res, 200, file.body, file.type, { cache });
        return;
      }

      if (url.pathname === "/api/pos" && method === "GET") {
        const purchaseOrders = await store.listPurchaseOrders({ activeOnly: true });
        send(res, 200, { purchaseOrders });
        return;
      }

      if (url.pathname === "/api/clock") {
        if (method !== "POST") {
          send(res, 405, { error: "method not allowed" }, "application/json; charset=utf-8", {
            headers: { allow: "POST" },
          });
          return;
        }
        if (!allowClock(ip)) {
          send(res, 429, { error: "too many requests" }, "application/json; charset=utf-8", {
            headers: { "retry-after": "60" },
          });
          return;
        }
        if (allowClockPinFail.isLimited(ip)) {
          sendClockPinLock(res);
          return;
        }
        const payload = await readJson(req);
        const pin = parsePin(payload.pin ?? payload.worker);
        if (!pin.ok) {
          send(res, 400, { error: pin.error });
          return;
        }
        const action = parseAction(payload.action);
        if (!action.ok) {
          send(res, 400, { error: action.error });
          return;
        }
        const times = formatTimes(now());
        try {
          if (action.value === "IN") {
            const po = parsePo(payload.po);
            if (!po.ok) {
              send(res, 400, { error: po.error });
              return;
            }
            const entry = await store.clockIn({
              pin: pin.value,
              po: po.value,
              clockIn: times,
              userAgent: userAgent(req),
            });
            send(res, 201, { entry });
            return;
          }
          const entry = await store.clockOut({
            pin: pin.value,
            clockOut: times,
            userAgent: userAgent(req),
          });
          send(res, 200, { entry });
          return;
        } catch (err) {
          if (err.status === 401) {
            sendClockFailure(res, ip, { pinFailed: true });
            return;
          }
          if (err.status === 400 || err.status === 409) {
            sendClockFailure(res, ip);
            return;
          }
          throw err;
        }
      }

      if (url.pathname === "/api/entries") {
        if (method !== "GET") {
          send(res, 405, { error: "method not allowed" }, "application/json; charset=utf-8", {
            headers: { allow: "GET" },
          });
          return;
        }
        if (!allowExport(ip)) {
          send(res, 429, { error: "too many requests" }, "application/json; charset=utf-8", {
            headers: { "retry-after": "60" },
          });
          return;
        }
        const auth = authorized(req.headers.authorization, exportToken);
        if (!auth.configured) {
          send(res, 503, { error: "export is not configured" });
          return;
        }
        if (!auth.ok) {
          if (!allowExportAuthFail(ip)) {
            send(res, 429, { error: "too many requests" }, "application/json; charset=utf-8", {
              headers: { "retry-after": "60" },
            });
            return;
          }
          send(res, 401, { error: "unauthorized" });
          return;
        }
        const since = parseSince(url.searchParams.get("since"));
        if (since.error) {
          send(res, 400, { error: since.error });
          return;
        }
        const entries = await store.list(since);
        if (entries.length > EXPORT_CAP) {
          send(res, 200, { entries: entries.slice(0, EXPORT_CAP), truncated: true });
          return;
        }
        send(res, 200, { entries });
        return;
      }

      if (url.pathname === "/api/admin/login" && method === "POST") {
        const payload = await readJson(req);
        const presented = typeof payload.password === "string" ? payload.password : "";
        const auth = authorized(`Bearer ${presented}`, adminPassword);
        if (!auth.configured) {
          send(res, 503, { error: "admin is not configured" });
          return;
        }
        if (!auth.ok) {
          if (!allowAdminAuthFail(ip)) {
            send(res, 429, { error: "too many requests" }, "application/json; charset=utf-8", {
              headers: { "retry-after": "60" },
            });
            return;
          }
          send(res, 401, { error: "unauthorized" });
          return;
        }
        send(res, 200, { ok: true });
        return;
      }

      if (url.pathname === "/api/admin/workers") {
        if (!requireAdmin(req, res)) return;
        if (method === "GET") {
          send(res, 200, { workers: await store.listWorkers() });
          return;
        }
        if (method === "POST") {
          const payload = await readJson(req);
          const name = parseWorkerName(payload.name);
          if (!name.ok) {
            send(res, 400, { error: name.error });
            return;
          }
          const pin = parsePin(payload.pin);
          if (!pin.ok) {
            send(res, 400, { error: pin.error });
            return;
          }
          const worker = await store.createWorker({ name: name.value, pin: pin.value });
          send(res, 201, { worker });
          return;
        }
        send(res, 405, { error: "method not allowed" }, "application/json; charset=utf-8", {
          headers: { allow: "GET, POST" },
        });
        return;
      }

      if (url.pathname.startsWith("/api/admin/workers/") && url.pathname.endsWith("/pin")) {
        if (!requireAdmin(req, res)) return;
        if (method !== "POST") {
          send(res, 405, { error: "method not allowed" }, "application/json; charset=utf-8", {
            headers: { allow: "POST" },
          });
          return;
        }
        const workerId = url.pathname.slice("/api/admin/workers/".length, -"/pin".length);
        if (!workerId || workerId.includes("/")) {
          send(res, 404, { error: "not found" });
          return;
        }
        const payload = await readJson(req);
        const pin = parsePin(payload.pin);
        if (!pin.ok) {
          send(res, 400, { error: pin.error });
          return;
        }
        const worker = await store.setWorkerPin(workerId, pin.value);
        send(res, 200, { worker });
        return;
      }

      if (url.pathname === "/api/admin/pos") {
        if (!requireAdmin(req, res)) return;
        if (method === "GET") {
          send(res, 200, { purchaseOrders: await store.listPurchaseOrders() });
          return;
        }
        if (method === "POST") {
          const payload = await readJson(req);
          const po = parsePo(payload.code ?? payload.po);
          if (!po.ok) {
            send(res, 400, { error: po.error });
            return;
          }
          const label =
            typeof payload.label === "string" ? payload.label.trim().slice(0, 80) : "";
          const purchaseOrder = await store.addPurchaseOrder({
            code: po.value,
            label,
            source: "manual",
          });
          send(res, 201, { purchaseOrder });
          return;
        }
        send(res, 405, { error: "method not allowed" }, "application/json; charset=utf-8", {
          headers: { allow: "GET, POST" },
        });
        return;
      }

      if (url.pathname === "/api/admin/pos/import" && method === "POST") {
        if (!requireAdmin(req, res)) return;
        if (!jobCostingLogsDir) {
          send(res, 503, {
            error: "Job-costing logs folder is not configured. Set JOB_COSTING_LOGS_DIR.",
          });
          return;
        }
        const result = await store.importPurchaseOrdersFromDir(jobCostingLogsDir);
        send(res, 200, result);
        return;
      }

      if (url.pathname === "/api/admin/open-shifts" && method === "GET") {
        if (!requireAdmin(req, res)) return;
        send(res, 200, { shifts: await store.listOpenShifts() });
        return;
      }

      send(res, 404, { error: "not found" });
    } catch (err) {
      if (err.status && err.publicMessage) {
        send(res, err.status, { error: err.publicMessage });
        return;
      }
      console.error("request failed");
      if (!res.headersSent) send(res, 500, { error: "server error" });
    }
  });
}
