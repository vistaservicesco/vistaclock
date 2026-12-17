export function hoursBetween(start, end) {
  const ms = end.getTime() - start.getTime();
  if (!Number.isFinite(ms) || ms < 0) return 0;
  return Math.round((ms / 3_600_000) * 10000) / 10000;
}
