import { NextRequest, NextResponse } from "next/server";
import { apiErrorResponse, requireAdmin } from "@/server/auth";
import { restoreStickerReference } from "@/server/stickerMutations";

export const dynamic = "force-dynamic";

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAdmin();
    const { id } = await params;

    const sticker = await restoreStickerReference({ id, user });
    return NextResponse.json({ ok: true, sticker });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
