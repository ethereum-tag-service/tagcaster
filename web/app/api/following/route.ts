import { handleFollowingRequest } from "@/lib/following/api";

// GET: the signed-in person's Following timeline. Shapes and errors: lib/following/api.ts.
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return handleFollowingRequest(request);
}
