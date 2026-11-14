// Date helpers. Days are plain "YYYY-MM-DD" strings in the athlete's local time.

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 86_400_000;

export function isDay(value: string): boolean {
  if (!DAY_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  return new Date(d.getTime() + n * MS_PER_DAY).toISOString().slice(0, 10);
}

export function daysBetween(start: string, end: string): number {
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / MS_PER_DAY);
}

/** "+01:00" / "-05:00" / "Z" → minutes east of UTC. */
export function offsetMinutes(offset: string | null | undefined): number {
  if (!offset || offset === "Z") return 0;
  const m = /^([+-])(\d{2}):?(\d{2})$/.exec(offset.trim());
  if (!m) return 0;
  const mins = Number(m[2]) * 60 + Number(m[3]);
  return m[1] === "-" ? -mins : mins;
}

/** Local calendar day of an ISO instant, given a UTC offset like "+01:00". */
export function localDay(iso: string, offset: string | null | undefined): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso.slice(0, 10);
  return new Date(t + offsetMinutes(offset) * 60_000).toISOString().slice(0, 10);
}

/** Local wall-clock time "YYYY-MM-DD HH:MM" of an ISO instant. */
export function localDateTime(iso: string, offset: string | null | undefined): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return iso;
  return new Date(t + offsetMinutes(offset) * 60_000).toISOString().slice(0, 16).replace("T", " ");
}

/** Today's date in an IANA time zone. */
export function todayInZone(timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

/** Today's date at a fixed UTC offset. */
export function todayAtOffset(offset: string): string {
  return localDay(new Date().toISOString(), offset);
}

export type DayRange = { start: string; end: string };

/**
 * Validates an optional start/end pair. Defaults to the last `defaultDays`
 * days ending `today`. Throws a readable error for bad input.
 */
export function resolveRange(
  start: string | undefined,
  end: string | undefined,
  today: string,
  defaultDays = 7,
  maxDays = 366,
): DayRange {
  if ((start && !isDay(start)) || (end && !isDay(end))) throw new Error("Dates must be YYYY-MM-DD.");
  const e = end || (start ? addDays(start, defaultDays - 1) : today);
  const s = start || addDays(e, -(defaultDays - 1));
  if (!isDay(s) || !isDay(e)) throw new Error("Dates must be YYYY-MM-DD.");
  if (s > e) throw new Error("start_date must be on or before end_date.");
  if (daysBetween(s, e) + 1 > maxDays) throw new Error(`Ask for at most ${maxDays} days at a time.`);
  return { start: s, end: e };
}
