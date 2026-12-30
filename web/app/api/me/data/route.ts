import { handlePersonDataRequest } from "@/lib/person/api";

// DELETE /api/me/data: delete everything Tagcaster stores for the signed-in person. Shapes and errors: lib/person/api.ts.
export const dynamic = "force-dynamic";

export function DELETE(request: Request): Promise<Response> {
  return handlePersonDataRequest("deleteAll", request);
}
