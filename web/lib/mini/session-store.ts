// Where the mini app keeps its sign-in session on Farcaster web (tagcaster-88r.52). Client-safe.
//
// One localStorage key holds the session token, its fid and its expiry. localStorage, not a cookie: the owner's storage
// test (2026-12-30) found that cookies, partitioned or not, are gone after the browser quits, and localStorage is not.
// The token goes out only as `Authorization: Bearer` from lib/mini/api-client.ts; requests keep `credentials: "omit"`.
//
// Every access is guarded: storage that is blocked, full or throwing reads as no session and writes nothing, so the
// mini app behaves as it did before sessions (tagcaster-88r.51). What is read is checked before use; anything else
// under the key is removed.

import { isSessionToken } from "@/lib/session-token";

export const SESSION_STORAGE_KEY = "tcSession";

/** `expiresAt`: milliseconds since the epoch, from the server's answer. */
export type StoredSession = { token: string; fid: number; expiresAt: number };

export type SessionStore = {
  /** The stored session, when it is well formed and not past its expiry by this browser's clock; otherwise null. */
  read: () => StoredSession | null;
  /** Stores `session` in place of any other; false when storage refused. */
  write: (session: StoredSession) => boolean;
  /**
   * Removes the stored session. With `token`: only when the stored one is still that token, so a tab does not remove
   * a session another tab has just stored in its place.
   */
  forget: (token?: string) => void;
};

function isFid(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

/** A well-formed session (shape only; expiry not checked), or null. */
export function parseStoredSession(value: unknown): StoredSession | null {
  if (!value || typeof value !== "object") return null;
  const { token, fid, expiresAt } = value as Record<string, unknown>;
  if (!isSessionToken(token) || !isFid(fid) || typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) return null;
  return { token, fid, expiresAt };
}

function browserStorage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function createSessionStore({
  storage = browserStorage,
  now = Date.now,
}: { storage?: () => Storage | null; now?: () => number } = {}): SessionStore {
  const rawRead = (): { raw: string | null; session: StoredSession | null } => {
    try {
      const raw = storage()?.getItem(SESSION_STORAGE_KEY) ?? null;
      if (raw === null) return { raw, session: null };
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        parsed = null;
      }
      return { raw, session: parseStoredSession(parsed) };
    } catch {
      return { raw: null, session: null };
    }
  };
  const remove = () => {
    try {
      storage()?.removeItem(SESSION_STORAGE_KEY);
    } catch {
      // Blocked storage: nothing was kept, nothing to remove.
    }
  };
  return {
    read() {
      const { raw, session } = rawRead();
      if (raw !== null && session === null) remove(); // not ours, or garbled
      if (!session) return null;
      if (!(session.expiresAt > now())) {
        remove();
        return null;
      }
      return session;
    },
    write(session) {
      try {
        const target = storage();
        if (!target) return false;
        target.setItem(
          SESSION_STORAGE_KEY,
          JSON.stringify({ token: session.token, fid: session.fid, expiresAt: session.expiresAt }),
        );
        return true;
      } catch {
        return false;
      }
    },
    forget(token) {
      if (token !== undefined && rawRead().session?.token !== token) return;
      remove();
    },
  };
}
