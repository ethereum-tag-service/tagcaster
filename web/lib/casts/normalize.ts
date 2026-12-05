// Neynar cast JSON -> Cast. Pure and lenient: unknown embed shapes become
// plain links or are dropped; nothing here throws on unexpected input.

import type { Cast, CastChannel, CastEmbed } from "./types";

const HASH_RE = /^0x[0-9a-f]{40}$/;

/** Lowercase, trim and 0x-prefix a cast hash. Returns null if it is not a 20-byte hex hash. */
export function normalizeCastHash(input: string): string | null {
  const trimmed = input.trim().toLowerCase();
  const prefixed = trimmed.startsWith("0x") ? trimmed : `0x${trimmed}`;
  return HASH_RE.test(prefixed) ? prefixed : null;
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Only http(s) URLs reach the page; anything else (javascript:, data:, junk) is dropped. */
function httpUrl(value: unknown): string | undefined {
  const s = str(value);
  if (!s) return undefined;
  try {
    const url = new URL(s);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|avif|svg)$/i;
const VIDEO_EXT_RE = /\.(m3u8|mp4|webm|mov)$/i;
const IMAGE_HOSTS = new Set(["imagedelivery.net", "i.imgur.com"]);
const VIDEO_HOSTS = new Set(["stream.warpcast.com", "stream.farcaster.xyz"]);

function mediaKindFromContentType(contentType: string | undefined): "image" | "video" | undefined {
  if (!contentType) return undefined;
  const ct = contentType.toLowerCase();
  if (ct.startsWith("image/")) return "image";
  if (ct.startsWith("video/") || ct.includes("mpegurl")) return "video";
  return undefined;
}

function mediaKindFromUrl(url: string): "image" | "video" | undefined {
  const { hostname, pathname } = new URL(url);
  if (IMAGE_HOSTS.has(hostname) || IMAGE_EXT_RE.test(pathname)) return "image";
  if (VIDEO_HOSTS.has(hostname) || VIDEO_EXT_RE.test(pathname)) return "video";
  return undefined;
}

function urlEmbed(raw: Json, url: string): CastEmbed {
  const metadata = isObject(raw.metadata) ? raw.metadata : {};
  const html = isObject(metadata.html) ? metadata.html : undefined;

  const kind =
    mediaKindFromContentType(str(metadata.content_type)) ??
    (isObject(metadata.image) ? "image" : undefined) ??
    (isObject(metadata.video) ? "video" : undefined) ??
    // Open Graph data means a web page, whatever the URL looks like.
    (html ? undefined : mediaKindFromUrl(url));
  if (kind) return { kind, url };

  const link: CastEmbed = { kind: "link", url };
  if (html) {
    const title = str(html.ogTitle);
    const siteName = str(html.ogSiteName);
    const ogImage = Array.isArray(html.ogImage) ? html.ogImage[0] : undefined;
    const imageUrl = isObject(ogImage) ? httpUrl(ogImage.url) : undefined;
    if (title) link.title = title;
    if (siteName) link.siteName = siteName;
    if (imageUrl) link.imageUrl = imageUrl;
  }
  return link;
}

function castEmbed(raw: Json): CastEmbed | undefined {
  const quoted = isObject(raw.cast) ? raw.cast : undefined;
  const castId = isObject(raw.cast_id) ? raw.cast_id : undefined;
  const hash = normalizeCastHash(str(quoted?.hash) ?? str(castId?.hash) ?? "");
  if (!hash) return undefined;

  const embed: Extract<CastEmbed, { kind: "cast" }> = { kind: "cast", hash };
  const author = isObject(quoted?.author) ? quoted.author : undefined;
  const username = str(author?.username);
  if (username) {
    embed.author = { username, displayName: str(author?.display_name) ?? username };
  }
  const text = str(quoted?.text);
  if (text) embed.text = text;
  return embed;
}

function normalizeEmbed(raw: unknown): CastEmbed | undefined {
  if (!isObject(raw)) return undefined;
  if (isObject(raw.cast) || isObject(raw.cast_id)) return castEmbed(raw);
  const url = httpUrl(raw.url);
  return url ? urlEmbed(raw, url) : undefined;
}

function normalizeChannel(raw: unknown): CastChannel | null {
  if (!isObject(raw)) return null;
  const id = str(raw.id);
  if (!id) return null;
  return { id, name: str(raw.name) ?? id, imageUrl: httpUrl(raw.image_url) ?? null };
}

function isoTimestamp(value: unknown): string | undefined {
  const s = str(value);
  if (!s) return undefined;
  const ms = Date.parse(s);
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString();
}

/** Returns null when the cast lacks a hash, timestamp or author fid. */
export function normalizeCast(raw: unknown): Cast | null {
  if (!isObject(raw)) return null;
  const hash = normalizeCastHash(str(raw.hash) ?? "");
  const timestamp = isoTimestamp(raw.timestamp);
  const author = isObject(raw.author) ? raw.author : undefined;
  const fid = author?.fid;
  if (!hash || !timestamp || !author || typeof fid !== "number") return null;

  const username = str(author.username) ?? `!${fid}`;
  const embeds = Array.isArray(raw.embeds)
    ? raw.embeds.map(normalizeEmbed).filter((e): e is CastEmbed => e !== undefined)
    : [];

  return {
    hash,
    timestamp,
    text: typeof raw.text === "string" ? raw.text : "",
    author: {
      fid,
      username,
      displayName: str(author.display_name) ?? username,
      pfpUrl: httpUrl(author.pfp_url) ?? null,
    },
    embeds,
    channel: normalizeChannel(raw.channel),
  };
}
