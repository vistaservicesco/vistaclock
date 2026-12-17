const NAME_MAX = 80;
const PO_MAX = 60;

function hasControl(value) {
  return /[\u0000-\u001F\u007F]/.test(value);
}

export function parsePin(input) {
  if (typeof input !== "string" && typeof input !== "number") {
    return { ok: false, error: "PIN must be exactly 4 digits" };
  }
  const value = String(input).trim();
  if (!/^\d{4}$/.test(value)) {
    return { ok: false, error: "PIN must be exactly 4 digits" };
  }
  return { ok: true, value };
}

export function parseWorkerName(input) {
  if (typeof input !== "string") {
    return { ok: false, error: "Worker name is required" };
  }
  const value = input.trim();
  if (!value) {
    return { ok: false, error: "Worker name is required" };
  }
  if (hasControl(value)) {
    return { ok: false, error: "Worker name contains invalid characters" };
  }
  if (value.length > NAME_MAX) {
    return { ok: false, error: "Worker name must be 80 characters or fewer" };
  }
  if (/^\d+$/.test(value)) {
    return { ok: false, error: "Worker name cannot be only digits" };
  }
  return { ok: true, value };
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

export { NAME_MAX, PO_MAX };
