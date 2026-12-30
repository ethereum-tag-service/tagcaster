import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { GET as siteOg } from "@/app/og/route";
import { GET as taggerOg } from "@/app/(site)/tagger/[address]/og/route";

/** First 16 hex digits of the SHA-256 of a response body. */
async function digest(response: Response): Promise<string> {
  return createHash("sha256")
    .update(Buffer.from(await response.arrayBuffer()))
    .digest("hex")
    .slice(0, 16);
}

// The tag card redesign (tagcaster-88r.46) does not cover these two cards: they must draw exactly as before it.
// The digests are of the PNGs drawn before that change. A deliberate change to either card updates its digest here.
describe("site and tagger cards", () => {
  it("draw the same image as before the tag card redesign", async () => {
    expect(await digest(await siteOg())).toBe("c6b0a72327cb93b0");
    const address = "0xd0883ec0d40106dbf99bb457a2a97e81444df026";
    const tagger = await taggerOg(new Request(`https://x/tagger/${address}/og`), {
      params: Promise.resolve({ address }),
    });
    expect(await digest(tagger)).toBe("3a0159a1267ff7cc");
  });
});
