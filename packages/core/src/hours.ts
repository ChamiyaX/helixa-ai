/**
 * Business hours in the workspace's time zone (IANA, e.g. Asia/Colombo).
 *
 * A week has zero or more [open, close) ranges per day in "HH:MM" (close may
 * be "24:00"); closures are whole local dates (holidays, Poya days). Overnight
 * opening is expressed as two ranges (e.g. Mon 20:00–24:00 and Tue 00:00–02:00).
 * Pure functions, no dependencies: used by the worker and the dashboard.
 */
import { z } from "zod";

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export const WEEKDAY_LABELS: Record<Weekday, string> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$|^24:00$/;
export const toMinutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

const rangeSchema = z
  .tuple([z.string().regex(TIME, "Use HH:MM"), z.string().regex(TIME, "Use HH:MM")])
  .refine(([a, b]) => toMinutes(a) < toMinutes(b), "Closing time must be after opening time");

const dayRanges = z
  .array(rangeSchema)
  .max(4, "At most 4 ranges per day")
  .refine((ranges) => {
    const sorted = [...ranges].sort((x, y) => toMinutes(x[0]) - toMinutes(y[0]));
    return sorted.every((r, i) => i === 0 || toMinutes(r[0]) >= toMinutes(sorted[i - 1]![1]));
  }, "Ranges overlap");

export const weeklyHoursSchema = z.object(
  Object.fromEntries(WEEKDAYS.map((d) => [d, dayRanges])) as Record<Weekday, typeof dayRanges>,
);
export type WeeklyHours = z.infer<typeof weeklyHoursSchema>;

export const closuresSchema = z
  .array(z.iso.date())
  .max(100, "At most 100 closed dates")
  .transform((d) => [...new Set(d)].sort());

export const DEFAULT_HOURS: WeeklyHours = {
  mon: [["09:00", "18:00"]],
  tue: [["09:00", "18:00"]],
  wed: [["09:00", "18:00"]],
  thu: [["09:00", "18:00"]],
  fri: [["09:00", "18:00"]],
  sat: [["09:00", "13:00"]],
  sun: [],
};

export type HoursConfig = { hours: WeeklyHours; closures: readonly string[]; timezone: string };

type LocalParts = { date: string; weekday: Weekday; minutes: number };

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      weekday: "short",
    });
    formatters.set(tz, f);
  }
  return f;
}

function parts(tz: string, at: Date) {
  const p = Object.fromEntries(
    formatter(tz)
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  return {
    y: Number(p.year),
    m: Number(p.month),
    d: Number(p.day),
    h: Number(p.hour) % 24,
    mi: Number(p.minute),
    s: Number(p.second),
    weekday: String(p.weekday).toLowerCase().slice(0, 3) as Weekday,
  };
}

export function isValidTimeZone(tz: string): boolean {
  try {
    formatter(tz);
    return true;
  } catch {
    return false;
  }
}

export function localParts(tz: string, at: Date): LocalParts {
  const p = parts(tz, at);
  return {
    date: `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`,
    weekday: p.weekday,
    minutes: p.h * 60 + p.mi,
  };
}

/** Offset of `tz` from UTC at an instant, in minutes. */
function offsetMinutes(tz: string, at: Date): number {
  const p = parts(tz, at);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
  return Math.round((asUtc - Math.floor(at.getTime() / 1000) * 1000) / 60000);
}

/** The instant of a local wall-clock time (date "YYYY-MM-DD", minutes after midnight). */
export function zonedInstant(tz: string, date: string, minutes: number): Date {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  const guess = Date.UTC(y, m - 1, d, 0, minutes);
  const off1 = offsetMinutes(tz, new Date(guess));
  let t = guess - off1 * 60000;
  const off2 = offsetMinutes(tz, new Date(t));
  if (off2 !== off1) t = guess - off2 * 60000;
  return new Date(t);
}

function addDays(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

function weekdayOf(date: string): Weekday {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return WEEKDAYS[(new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7]!;
}

/** Opening ranges (minutes) for a local date; none on a closure date. */
export function rangesOn(cfg: HoursConfig, date: string): [number, number][] {
  if (cfg.closures.includes(date)) return [];
  return (cfg.hours[weekdayOf(date)] ?? [])
    .map(([a, b]) => [toMinutes(a), toMinutes(b)] as [number, number])
    .sort((x, y) => x[0] - y[0]);
}

export function isOpen(cfg: HoursConfig, now: Date): boolean {
  const l = localParts(cfg.timezone, now);
  return rangesOn(cfg, l.date).some(([a, b]) => l.minutes >= a && l.minutes < b);
}

/** When the business next opens (null if it never does in the next 14 days). */
export function nextOpening(cfg: HoursConfig, now: Date): Date | null {
  const l = localParts(cfg.timezone, now);
  for (let i = 0; i <= 14; i++) {
    const date = addDays(l.date, i);
    for (const [a] of rangesOn(cfg, date)) {
      if (i > 0 || a > l.minutes) return zonedInstant(cfg.timezone, date, a);
    }
  }
  return null;
}

/**
 * When the current closed period began (the latest closing time before now),
 * or null if the business has not been open in the last 14 days. Used to send
 * an out-of-hours reply once per closed period, not once per message.
 */
export function closedSince(cfg: HoursConfig, now: Date): Date | null {
  const l = localParts(cfg.timezone, now);
  for (let i = 0; i <= 14; i++) {
    const date = addDays(l.date, -i);
    const ends = rangesOn(cfg, date)
      .map(([, b]) => b)
      .filter((b) => i > 0 || b <= l.minutes);
    if (ends.length) return zonedInstant(cfg.timezone, date, Math.max(...ends));
  }
  return null;
}

/** "Mon 9:00 AM"-style label for a reply such as "we open again at …". */
export function formatOpening(at: Date, tz: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: tz,
    weekday: "long",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(at);
}
