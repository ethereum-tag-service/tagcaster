import { handleSessionRequest } from "@/lib/session/api";

// POST /api/session: a 30-day sign-in session for the mini app on Farcaster web, from a recent Quick Auth token.
// Shapes and errors: lib/session/api.ts.
export const dynamic = "force-dynamic";

export function POST(request: Request): Promise<Response> {
  return handleSessionRequest("create", request);
}
