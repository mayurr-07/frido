import { apiErrorResponse, destroySession } from "@/server/auth";

export const dynamic = "force-dynamic";

export async function POST() {
  try {
    await destroySession();
    return Response.json({ ok: true });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
