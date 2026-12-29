import { ImageResponse } from "next/og";
import { OG_CACHE_CONTROL, OG_SIZE, TaggerCard, ogFonts } from "@/lib/og-card";
import { normalizeAddress } from "@/lib/subgraph";

/** Link-preview image for a tagger page (`taggerImagePath`): the address, from the URL alone (no subgraph query). */
export async function GET(_request: Request, { params }: { params: Promise<{ address: string }> }) {
  let address: string;
  try {
    address = normalizeAddress((await params).address);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  return new ImageResponse(<TaggerCard address={address} />, {
    ...OG_SIZE,
    fonts: await ogFonts(),
    headers: { "Cache-Control": OG_CACHE_CONTROL },
  });
}
