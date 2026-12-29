import { handleFollowRequest } from "@/lib/follows/api";

// GET: the signed-in person's follows. POST {"tag": "#base"}: follow a tag. Shapes and errors: lib/follows/api.ts.
export const dynamic = "force-dynamic";

export function GET(request: Request): Promise<Response> {
  return handleFollowRequest("list", request);
}

export function POST(request: Request): Promise<Response> {
  return handleFollowRequest("follow", request);
}
