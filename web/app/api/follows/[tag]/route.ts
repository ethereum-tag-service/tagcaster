import { handleFollowRequest } from "@/lib/follows/api";

// DELETE /api/follows/<tag>: unfollow a tag (URL-encoded, with or without #). Shapes and errors: lib/follows/api.ts.
export const dynamic = "force-dynamic";

export function DELETE(request: Request): Promise<Response> {
  return handleFollowRequest("unfollow", request);
}
