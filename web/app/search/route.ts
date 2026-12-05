import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { searchRedirectPath } from "@/lib/view/search";

/** GET /search?q=… → /tag/<name>, or / for an empty query. */
export function GET(request: NextRequest) {
  redirect(searchRedirectPath(request.nextUrl.searchParams.get("q")));
}
