import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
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
const SESSION_COOKIE = "vista_clock_session";
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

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

function parseCookies(header) {
  const out = Object.create(null);
  if (typeof header !== "string" || !header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (key) out[key] = value;
  }
  return out;
}

function signSession(expMs, nonce, secret) {
  return createHmac("sha256", secret).update(`${expMs}.${nonce}`).digest("base64url");
}

function cookieSecure(req) {
  const proto = req.headers["x-forwarded-proto"];
  if (typeof proto === "string") return proto.split(",")[0].trim() === "https";
  return process.env.NODE_ENV === "production";
}

function mintSessionCookie(req, secret, nowMs = Date.now()) {
  const expMs = nowMs + SESSION_TTL_MS;
  const nonce = randomBytes(16).toString("base64url");
  const sig = signSession(expMs, nonce, secret);
  const value = `${expMs}.${nonce}.${sig}`;
  const maxAge = Math.floor(SESSION_TTL_MS / 1000);
  const secure = cookieSecure(req) ? "; Secure" : "";
  return {
    value,
    header: `${SESSION_COOKIE}=${value}; Path=/; HttpOnly${secure}; SameSite=Strict; Max-Age=${maxAge}`,
  };
}

function clearSessionCookie(req) {
  const secure = cookieSecure(req) ? "; Secure" : "";
  return `${SESSION_COOKIE}=; Path=/; HttpOnly${secure}; SameSite=Strict; Max-Age=0`;
}

function sessionOk(req, secret) {
  if (!secret) return false;
  const cookies = parseCookies(req.headers.cookie);
  const raw = cookies[SESSION_COOKIE];
  if (!raw) return false;
  const parts = raw.split(".");
  if (parts.length !== 3) return false;
  const [expRaw, nonce, sig] = parts;
  const expMs = Number(expRaw);
  if (!Number.isFinite(expMs) || expMs < Date.now()) return false;
  if (!nonce || !sig) return false;
  const expected = Buffer.from(signSession(expMs, nonce, secret));
  const presented = Buffer.from(sig);
  if (presented.length !== expected.length) {
    timingSafeEqual(expected, expected);
    return false;
  }
  return timingSafeEqual(presented, expected);
}

function sameOriginWrite(req) {
  const site = req.headers["sec-fetch-site"];
  if (site === "same-origin" || site === "none") return true;
  if (typeof site === "string" && site.length) return false;
  const origin = req.headers.origin;
  if (!origin || origin === "null") return false;
  try {
    const host = req.headers.host;
    if (!host) return false;
    return new URL(origin).host === host;
  } catch {
    return false;
  }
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
  clockToken = "",
  clockLimit,
  clockAuthFailLimit,
  exportLimit,
  exportAuthFailLimit,
  now = () => new Date(),
}) {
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

      if (url.pathname === "/api/session" && method === "GET") {
        if (!clockToken) {
          send(res, 503, { error: "admin unlock is not configured", unlocked: false });
          return;
        }
        send(res, 200, { unlocked: sessionOk(req, clockToken) });
        return;
      }

      if (url.pathname === "/api/unlock") {
        if (method !== "POST") {
          send(res, 405, { error: "method not allowed" }, "application/json; charset=utf-8", {
            headers: { allow: "POST" },
          });
          return;
        }
        if (!sameOriginWrite(req)) {
          send(res, 403, { error: "forbidden" });
          return;
        }
        const auth = authorized(req.headers.authorization, clockToken);
        if (!auth.configured) {
          send(res, 503, { error: "admin unlock is not configured" });
          return;
        }
        if (!auth.ok) {
          if (!allowClockAuthFail(ip)) {
            send(res, 429, { error: "too many requests" }, "application/json; charset=utf-8", {
              headers: { "retry-after": "60" },
            });
            return;
          }
          send(res, 401, { error: "unauthorized" });
          return;
        }
        const session = mintSessionCookie(req, clockToken, now().getTime());
        send(res, 200, { unlocked: true }, "application/json; charset=utf-8", {
          headers: { "set-cookie": session.header },
        });
        return;
      }

      if (url.pathname === "/api/lock") {
        if (method !== "POST") {
          send(res, 405, { error: "method not allowed" }, "application/json; charset=utf-8", {
            headers: { allow: "POST" },
          });
          return;
        }
        if (!sameOriginWrite(req)) {
          send(res, 403, { error: "forbidden" });
          return;
        }
        send(res, 200, { unlocked: false }, "application/json; charset=utf-8", {
          headers: { "set-cookie": clearSessionCookie(req) },
        });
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
        if (!clockToken) {
          send(res, 503, { error: "admin unlock is not configured" });
          return;
        }
        const bearer = authorized(req.headers.authorization, clockToken);
        const unlocked = bearer.ok || sessionOk(req, clockToken);
        if (!unlocked) {
          if (!allowClockAuthFail(ip)) {
            send(res, 429, { error: "too many requests" }, "application/json; charset=utf-8", {
              headers: { "retry-after": "60" },
            });
            return;
          }
          send(res, 401, { error: "unauthorized" });
          return;
        }
        if (!bearer.ok && !sameOriginWrite(req)) {
          send(res, 403, { error: "forbidden" });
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
