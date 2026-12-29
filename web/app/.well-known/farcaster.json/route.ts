import { farcasterManifest, MANIFEST_CACHE_CONTROL } from "@/lib/farcaster-manifest";

// Read per request so the association and Neynar client id come from the serving deployment's environment.
export const dynamic = "force-dynamic";

/** GET /.well-known/farcaster.json: the mini app manifest (`lib/farcaster-manifest.ts`). */
export function GET() {
  return Response.json(farcasterManifest(process.env), {
    headers: { "Cache-Control": MANIFEST_CACHE_CONTROL },
  });
}
