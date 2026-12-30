const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const pad = (n: number) => String(n).padStart(2, "0");

/** "28 Nov 2026, 04:05 UTC". Fixed format so server and client render the same string. */
export function formatUtc(date: Date): string {
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}, ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())} UTC`;
}

/** "28 Nov 2026": the UTC date alone. */
export function formatUtcDate(date: Date): string {
  return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/**
 * Short age of `date` at `now` (Unix ms): "now" under a minute, "12m", "3h", "5d", then the UTC date ("28 Nov 2026").
 * A date in the future (clock skew) reads "now".
 */
export function formatRelative(date: Date, now: number): string {
  const seconds = Math.floor((now - date.getTime()) / 1000);
  if (seconds < 60) return "now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  if (seconds < 7 * 86_400) return `${Math.floor(seconds / 86_400)}d`;
  return formatUtcDate(date);
}

const validDate =(date: Date): Date | null => (Number.isNaN(date.getTime()) ? null : date);

/**
 * Parses an ISO timestamp; null when invalid. A date-time with no `Z` or
 * offset is read as UTC, not runtime local time.
 */
export function parseIso(value: string): Date | null {
  const trimmed = value.trim();
  const hasTime = /\d[T ]\d/.test(trimmed);
  const hasZone = /(?:Z|[+-]\d{2}(?::?\d{2})?)$/i.test(trimmed);
  return validDate(new Date(hasTime && !hasZone ? `${trimmed}Z` : trimmed));
}

/** Date for unix seconds; null when not finite or out of Date range. */
export function dateFromUnixSeconds(seconds: number): Date | null {
  return Number.isFinite(seconds) ? validDate(new Date(seconds * 1000)) : null;
}

/** 0x4b97…4506 */
export function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 6)}…${address.slice(-4)}` : address;
}

/** The URL when it is absolute http(s), otherwise null. */
export function safeHttpUrl(value: string | undefined | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/** Host without a leading www. */
export function hostOf(value: string): string {
  try {
    return new URL(value).hostname.replace(/^www\./, "");
  } catch {
    return value;
  }
}

/** First character of the name, uppercased; "?" when empty. */
export function initialOf(name: string): string {
  const first = Array.from(name.trim().replace(/^@/, ""))[0];
  return first ? first.toUpperCase() : "?";
}

const AVATAR_COLORS = ["#3A2799", "#1F6F5C", "#9A4A12", "#2F5E9E", "#7A2E5C", "#4A5A12"];

/** Stable fallback avatar colour for a username. */
export function avatarColor(seed: string): string {
  let hash = 0;
  for (const ch of seed) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}

/** Direct video files a browser can play; HLS (.m3u8) and others get a link. */
export function isPlayableVideo(value: string): boolean {
  try {
    return /\.(mp4|webm|mov|m4v)$/i.test(new URL(value).pathname);
  } catch {
    return false;
  }
}
