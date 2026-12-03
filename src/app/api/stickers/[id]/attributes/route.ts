import { NextRequest, NextResponse } from "next/server";
import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import {
  attributeEditHistory,
  stickerDocuments,
  stickerReferences,
} from "@/db/schema";
import { ApiError, apiErrorResponse, requireAdmin, requireUser } from "@/server/auth";
import { assertValidUuid } from "@/server/dbLocks";
import {
  serializeStickerReference,
  updateStickerAttributes,
} from "@/server/stickerMutations";

export const dynamic = "force-dynamic";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    await requireUser();
    const { id: rawId } = await params;
    const id = assertValidUuid(rawId, "sticker ID");

    const [stickerRows, historyRows] = await Promise.all([
      db
        .select({
          sticker: stickerReferences,
          filename: stickerDocuments.filename,
          source: stickerDocuments.source,
        })
        .from(stickerReferences)
        .leftJoin(stickerDocuments, eq(stickerReferences.documentId, stickerDocuments.id))
        .where(eq(stickerReferences.id, id))
        .limit(1),
      db
        .select()
        .from(attributeEditHistory)
        .where(
          and(
            eq(attributeEditHistory.entityType, "sticker_reference"),
            eq(attributeEditHistory.entityKey, id)
          )
        )
        .orderBy(desc(attributeEditHistory.editedAt))
        .limit(30),
    ]);

    if (stickerRows.length === 0) {
      return NextResponse.json({ error: "Sticker reference not found" }, { status: 404 });
    }

    const row = stickerRows[0];
    return NextResponse.json({
      ok: true,
      sticker: serializeStickerReference(row.sticker, {
        filename: row.filename ?? "",
        source: row.source ?? "uploaded",
      }),
      history: historyRows.map((h) => ({
        id: h.id,
        fieldName: h.fieldName,
        oldValue: h.oldValue,
        newValue: h.newValue,
        source: h.source,
        editedByName: h.editedByName,
        editedAt: h.editedAt.toISOString(),
      })),
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await requireAdmin();
    const { id } = await params;

    const rawBody = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    if (!rawBody || typeof rawBody !== "object") {
      throw new ApiError(400, "Invalid JSON payload");
    }

    const result = await updateStickerAttributes({ id, user, rawBody });

    return NextResponse.json({
      ok: true,
      changedCount: result.changedCount,
      sticker: serializeStickerReference(result.updated, result.doc),
      history: result.historyRows.map((h) => ({
        id: h.id,
        fieldName: h.fieldName,
        oldValue: h.oldValue,
        newValue: h.newValue,
        source: h.source,
        editedByName: h.editedByName,
        editedAt: h.editedAt.toISOString(),
      })),
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
