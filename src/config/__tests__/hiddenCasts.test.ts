import { describe, expect, it } from "vitest";
import { readHiddenCastSettings } from "../index.js";

describe("readHiddenCastSettings (tagcaster-mau)", () => {
  it("defaults: on, 600 s grace, the Farcaster app API", () => {
    expect(readHiddenCastSettings({})).toEqual({
      skipHiddenCasts: true,
      hiddenCastGraceSeconds: 600,
      farcasterAppApiUrl: "https://api.farcaster.xyz",
    });
  });

  it("TAGCASTER_SKIP_HIDDEN_CASTS: only 'false' turns it off", () => {
    expect(readHiddenCastSettings({ TAGCASTER_SKIP_HIDDEN_CASTS: "false" }).skipHiddenCasts).toBe(false);
    expect(readHiddenCastSettings({ TAGCASTER_SKIP_HIDDEN_CASTS: " FALSE " }).skipHiddenCasts).toBe(false);
    for (const value of ["true", "", "1", "0", "no"]) {
      expect(readHiddenCastSettings({ TAGCASTER_SKIP_HIDDEN_CASTS: value }).skipHiddenCasts).toBe(true);
    }
  });

  it("reads the grace period and the API URL", () => {
    expect(
      readHiddenCastSettings({
        TAGCASTER_HIDDEN_CAST_GRACE_SECONDS: "0",
        FARCASTER_APP_API_URL: "http://127.0.0.1:9999",
      }),
    ).toMatchObject({ hiddenCastGraceSeconds: 0, farcasterAppApiUrl: "http://127.0.0.1:9999" });
    expect(readHiddenCastSettings({ TAGCASTER_HIDDEN_CAST_GRACE_SECONDS: " 120 " }).hiddenCastGraceSeconds).toBe(120);
    expect(readHiddenCastSettings({ TAGCASTER_HIDDEN_CAST_GRACE_SECONDS: "" }).hiddenCastGraceSeconds).toBe(600);
  });

  it("refuses a grace period that is not a whole number of seconds", () => {
    for (const value of ["abc", "-1", "1.5", "10m", "NaN"]) {
      expect(() => readHiddenCastSettings({ TAGCASTER_HIDDEN_CAST_GRACE_SECONDS: value })).toThrow(
        /TAGCASTER_HIDDEN_CAST_GRACE_SECONDS/,
      );
    }
  });

  it("refuses an API URL that is not http(s)", () => {
    for (const value of ["api.farcaster.xyz", "ftp://api.farcaster.xyz", "https://"]) {
      expect(() => readHiddenCastSettings({ FARCASTER_APP_API_URL: value })).toThrow(/FARCASTER_APP_API_URL/);
    }
  });
});
