import { NextRequest, NextResponse } from "next/server";
import { ApiError, apiErrorResponse, requireAdmin } from "@/server/auth";
import {
  archiveRequestSchema,
  archiveStickerReference,
} from "@/server/stickerMutations";

export const dynamic = "force-dynamic";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAdmin();
    const { id } = await params;

    let rawBody: unknown = {};
    const bodyText = await request.text();
    if (bodyText.trim().length > 0) {
      try {
        rawBody = JSON.parse(bodyText);
      } catch {
        throw new ApiError(400, "Invalid JSON body");
      }
    }

    const parsed = archiveRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      throw new ApiError(
        422,
        parsed.error.issues[0]?.message ?? "Invalid archive request",
        parsed.error.flatten()
      );
    }

    const sticker = await archiveStickerReference({
      id,
      reason: parsed.data.reason,
      user,
    });

    return NextResponse.json({ ok: true, sticker });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
