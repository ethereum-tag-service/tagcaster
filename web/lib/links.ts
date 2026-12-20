// Outbound link builders for the viewer.
//
// Builders fed by subgraph data return null on a value they cannot link, so one
// bad field drops one link instead of failing a page. Only configuration (an
// invalid ETSCAN_URL) throws.

export const FARCASTER_BASE = "https://farcaster.xyz";
export const BASESCAN_BASE = "https://sepolia.basescan.org";
export const DEFAULT_ETSCAN_URL = "https://sepolia.scan.ets.xyz";

const CAST_HASH_RE = /^0x[0-9a-fA-F]{40}$/;
const TX_HASH_RE = /^0x[0-9a-fA-F]{64}$/;
// Tagging record and tag ids are uint256 decimals.
const ETS_ID_RE = /^[0-9]{1,78}$/;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const USERNAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,63}$/;

type Maybe = string | null | undefined;

/**
 * A cast on farcaster.xyz, by hash alone. warpcast.com/~/conversations/<hash>
 * (the processor's target URI) redirects to this path.
 */
export function farcasterCastUrl(castHash: Maybe): string | null {
  if (typeof castHash !== "string" || !CAST_HASH_RE.test(castHash)) return null;
  return `${FARCASTER_BASE}/~/conversations/${castHash.toLowerCase()}`;
}

export function basescanTxUrl(txHash: Maybe): string | null {
  if (typeof txHash !== "string" || !TX_HASH_RE.test(txHash)) return null;
  return `${BASESCAN_BASE}/tx/${txHash.toLowerCase()}`;
}

/** t4.ag, ETS's TAG coin site, on Base Sepolia. */
export const T4AG_BASE = "https://sepolia.t4.ag";

/** A tag's page on t4.ag: /tag/<machine name>. */
export function t4agTagUrl(machineName: Maybe): string | null {
  if (typeof machineName !== "string" || machineName === "") return null;
  return `${T4AG_BASE}/tag/${encodeURIComponent(machineName)}`;
}

/** A token (a tag's TAG coin) on Basescan. */
export function basescanTokenUrl(address: Maybe): string | null {
  if (typeof address !== "string" || !ADDRESS_RE.test(address)) return null;
  return `${BASESCAN_BASE}/token/${address.toLowerCase()}`;
}

/** Tagscan (the ETS explorer, formerly ETScan) base URL: ETSCAN_URL (server-side env) or the Base Sepolia default. No trailing slash. */
export function etscanBase(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const raw = env.ETSCAN_URL?.trim();
  if (!raw) return DEFAULT_ETSCAN_URL;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("ETSCAN_URL is not a valid URL");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("ETSCAN_URL must be an http(s) URL");
  }
  return raw.replace(/\/+$/, "");
}

/** Tagscan record page: /records/<tagging record id>. */
export function etscanRecordUrl(recordId: Maybe, base: string = etscanBase()): string | null {
  if (typeof recordId !== "string" || !ETS_ID_RE.test(recordId)) return null;
  return `${base}/records/${recordId}`;
}

/** Tagscan user page: /users/<address>, lowercased. */
export function etscanUserUrl(address: Maybe, base: string = etscanBase()): string | null {
  if (typeof address !== "string" || !ADDRESS_RE.test(address)) return null;
  return `${base}/users/${address.toLowerCase()}`;
}

/** Tagscan channel page: /channels/<address>, lowercased. */
export function etscanChannelUrl(address: Maybe, base: string = etscanBase()): string | null {
  if (typeof address !== "string" || !ADDRESS_RE.test(address)) return null;
  return `${base}/channels/${address.toLowerCase()}`;
}

/** Farcaster profile on farcaster.xyz. Usernames are [a-z0-9-] with an optional .eth suffix. */
export function farcasterProfileUrl(username: Maybe): string | null {
  if (typeof username !== "string" || !USERNAME_RE.test(username)) return null;
  return `${FARCASTER_BASE}/${username}`;
}

/** Tagscan tag page: /tags/<tag id>. The route param is named [address] but takes the ETS tag id. */
export function etscanTagUrl(tagId: Maybe, base: string = etscanBase()): string | null {
  if (typeof tagId !== "string" || !ETS_ID_RE.test(tagId)) return null;
  return `${base}/tags/${tagId}`;
}
