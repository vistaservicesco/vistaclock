import { timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { renderPage } from "./page.js";
import { staticAssets } from "./static-assets.js";
import { formatTimes } from "./time.js";
import { parseAction, parsePo, parseSince, parseWorker } from "./validate.js";

const pageHtml = renderPage();
const staticFiles = Object.fromEntries(
  staticAssets.map((asset) => [
    asset.path,
    {
      type: asset.type,
      body: asset.encoding === "base64" ? Buffer.from(asset.body, "base64") : asset.body,
    },
  ]),
);

const BODY_LIMIT = 2048;
const EXPORT_CAP = 5000;

function clientIp(req) {
  // On the hosted app the TCP peer is the platform edge, shared by everyone.
  // Prefer platform-forwarded client IPs there. Locally keep the TCP peer so
  // visitors cannot rotate X-Forwarded-For to bypass limits in development.
  const hosted = process.env.NODE_ENV === "production" || Boolean(process.env.CURSOR_APP_ID);
  if (hosted) {
    const realIp = req.headers["x-real-ip"];
    if (typeof realIp === "string" && realIp.trim()) return realIp.trim();
    const forwarded = req.headers["x-forwarded-for"];
    if (typeof forwarded === "string" && forwarded.trim()) {
      return forwarded.split(",")[0].trim() || "unknown";
    }
  }
  return req.socket.remoteAddress || "unknown";
}

function userAgent(req) {
  const value = req.headers["user-agent"];
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001F\u007F]/g, "").slice(0, 400);
}

function createLimiter({ windowMs, max }) {
  const hits = new Map();
  return (key) => {
    const now = Date.now();
    const recent = (hits.get(key) || []).filter((stamp) => now - stamp < windowMs);
    if (recent.length >= max) {
      hits.set(key, recent);
      return false;
    }
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 5000) {
      for (const [id, stamps] of hits) {
        if (stamps.every((stamp) => now - stamp >= windowMs)) hits.delete(id);
      }
    }
    return true;
  };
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

/** Parse WORKER_PINS: comma/space/newline-separated 4-digit PINs. */
export function parseWorkerPins(raw) {
  if (typeof raw !== "string" || !raw.trim()) return [];
  const pins = [];
  const seen = new Set();
  for (const part of raw.split(/[\s,;]+/)) {
    const pin = part.trim();
    if (!pin) continue;
    if (!/^\d{4}$/.test(pin)) continue;
    if (seen.has(pin)) continue;
    seen.add(pin);
    pins.push(pin);
  }
  return pins;
}

function pinAllowed(pin, allowedPins) {
  if (!allowedPins.length) return false;
  const presented = Buffer.from(pin);
  let ok = false;
  for (const allowed of allowedPins) {
    const expected = Buffer.from(allowed);
    if (presented.length === expected.length && timingSafeEqual(presented, expected)) ok = true;
    else timingSafeEqual(expected, expected);
  }
  return ok;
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

export function createApp({
  store,
  exportToken = "",
  workerPins = [],
  clockLimit,
  clockAuthFailLimit,
  exportLimit,
  exportAuthFailLimit,
  now = () => new Date(),
}) {
  const allowedPins = Array.isArray(workerPins)
    ? workerPins.filter((pin) => typeof pin === "string" && /^\d{4}$/.test(pin))
    : parseWorkerPins(String(workerPins || ""));
  const allowClock = createLimiter(clockLimit || { windowMs: 60_000, max: 30 });
  const allowClockAuthFail = createLimiter(clockAuthFailLimit || { windowMs: 60_000, max: 10 });
  const allowExport = createLimiter(exportLimit || { windowMs: 60_000, max: 60 });
  const allowExportAuthFail = createLimiter(exportAuthFailLimit || { windowMs: 60_000, max: 10 });

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url || "/", "http://localhost");
      const method = req.method || "GET";
      const ip = clientIp(req);

      if (method === "GET" && url.pathname === "/") {
        send(res, 200, pageHtml, "text/html; charset=utf-8");
        return;
      }

      const file = staticFiles[url.pathname];
      if (method === "GET" && file) {
        const cache = url.pathname.startsWith("/fonts/") ? "public, max-age=86400" : "no-store";
        send(res, 200, file.body, file.type, { cache });
        return;
      }

      if (url.pathname === "/api/clock") {
        if (method !== "POST") {
          send(res, 405, { error: "method not allowed" }, "application/json; charset=utf-8", {
            headers: { allow: "POST" },
          });
          return;
        }
        const raw = await readBody(req);
        let payload;
        try {
          payload = JSON.parse(raw || "");
        } catch {
          send(res, 400, { error: "invalid JSON" });
          return;
        }
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
          send(res, 400, { error: "invalid JSON" });
          return;
        }
        const worker = parseWorker(payload.worker);
        if (!worker.ok) {
          send(res, 400, { error: worker.error });
          return;
        }
        if (!allowedPins.length) {
          send(res, 503, { error: "worker PINs are not configured" });
          return;
        }
        if (!pinAllowed(worker.value, allowedPins)) {
          if (!allowClockAuthFail(ip)) {
            send(res, 429, { error: "too many requests" }, "application/json; charset=utf-8", {
              headers: { "retry-after": "60" },
            });
            return;
          }
          send(res, 401, { error: "unauthorized" });
          return;
        }
        if (!allowClock(ip)) {
          send(res, 429, { error: "too many requests" }, "application/json; charset=utf-8", {
            headers: { "retry-after": "60" },
          });
          return;
        }
        const po = parsePo(payload.po);
        if (!po.ok) {
          send(res, 400, { error: po.error });
          return;
        }
        const action = parseAction(payload.action);
        if (!action.ok) {
          send(res, 400, { error: action.error });
          return;
        }
        const times = formatTimes(now());
        const entry = await store.append({
          workerValue: worker.value,
          workerKind: worker.kind,
          po: po.value,
          action: action.value,
          serverTime: times.serverTime,
          timestamp: times.timestamp,
          chicagoTime: times.chicagoTime,
          userAgent: userAgent(req),
        });
        send(res, 201, { entry });
        return;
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
