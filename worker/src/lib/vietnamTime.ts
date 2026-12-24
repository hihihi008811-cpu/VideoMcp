// Vietnam is UTC+7 all year (no daylight saving), so a fixed offset is exact.
const OFFSET = 7 * 60 * 60;
const DAY = 24 * 60 * 60;

/** The calendar date in Asia/Ho_Chi_Minh as YYYY-MM-DD. */
export function vietnamDay(unixSeconds: number): string {
  return new Date((unixSeconds + OFFSET) * 1000).toISOString().slice(0, 10);
}

export function secondsUntilReset(unixSeconds: number): number {
  return DAY - ((unixSeconds + OFFSET) % DAY);
}
