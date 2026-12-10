const NAME_MAX = 80;
const PO_MAX = 60;

function hasControl(value) {
  return /[\u0000-\u001F\u007F]/.test(value);
}

export function parseWorker(input) {
  if (typeof input !== "string") {
    return { ok: false, error: "Name or 4-digit PIN is required" };
  }
  const value = input.trim();
  if (!value) {
    return { ok: false, error: "Name or 4-digit PIN is required" };
  }
  if (hasControl(value)) {
    return { ok: false, error: "Name or PIN contains invalid characters" };
  }
  if (/^\d+$/.test(value)) {
    if (!/^\d{4}$/.test(value)) {
      return { ok: false, error: "PIN must be exactly 4 digits" };
    }
    return { ok: true, value, kind: "pin" };
  }
  if (value.length > NAME_MAX) {
    return { ok: false, error: "Name must be 80 characters or fewer" };
  }
  return { ok: true, value, kind: "name" };
}

export function parsePo(input) {
  if (typeof input !== "string") {
    return { ok: false, error: "PO number / job name is required" };
  }
  const value = input.trim();
  if (!value) {
    return { ok: false, error: "PO number / job name is required" };
  }
  if (hasControl(value)) {
    return { ok: false, error: "PO number / job name contains invalid characters" };
  }
  if (value.length > PO_MAX) {
    return { ok: false, error: "PO number / job name must be 60 characters or fewer" };
  }
  return { ok: true, value };
}

export function parseAction(input) {
  if (input !== "IN" && input !== "OUT") {
    return { ok: false, error: "Action must be IN or OUT" };
  }
  return { ok: true, value: input };
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T/;

export function parseSince(raw) {
  if (raw == null || raw === "") return {};
  if (typeof raw !== "string" || raw.length > 80) {
    return { error: "invalid since" };
  }
  if (ISO_TIME.test(raw)) {
    const ms = Date.parse(raw);
    if (Number.isNaN(ms)) return { error: "invalid since" };
    return { sinceTime: new Date(ms) };
  }
  return { sinceId: raw };
}
