function pad(n) {
  return String(n).padStart(2, "0");
}

function normalizeOffset(name) {
  const raw = String(name || "").replace(/^GMT|^UTC/, "");
  if (raw === "" || raw === "Z") return "+00:00";
  const match = raw.match(/^([+-])(\d{1,2})(?::?(\d{2}))?$/);
  if (!match) return "+00:00";
  return `${match[1]}${match[2].padStart(2, "0")}:${(match[3] || "00").padStart(2, "0")}`;
}

export function formatUtc(date) {
  const ms = String(date.getUTCMilliseconds()).padStart(3, "0");
  return (
    `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}.${ms}+00:00`
  );
}

export function formatZone(date, timeZone) {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZoneName: "longOffset",
  });
  const parts = Object.fromEntries(dtf.formatToParts(date).map((part) => [part.type, part.value]));
  const hour = parts.hour === "24" ? "00" : parts.hour;
  const ms = String(date.getMilliseconds()).padStart(3, "0");
  return `${parts.year}-${parts.month}-${parts.day}T${hour}:${parts.minute}:${parts.second}.${ms}${normalizeOffset(parts.timeZoneName)}`;
}

export function formatTimes(date) {
  return {
    serverTime: date,
    timestamp: formatUtc(date),
    chicagoTime: formatZone(date, "America/Chicago"),
  };
}
