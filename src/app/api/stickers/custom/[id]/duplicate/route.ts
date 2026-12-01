/**
 * POST /api/stickers/custom/[id]/duplicate
 *
 * Clones an existing custom sticker template into a separate DB row
 * with a new UUID while preserving the original template untouched.
 * Restricted to super_admin per Admin Decision Gate A (SEC-03 Option 1).
 */
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { customStickerTemplates } from "@/db/schema";
import { apiErrorResponse, ApiError, requireAdmin } from "@/server/auth";
import {
  assertTemplateUuid,
  duplicateCustomTemplateSchema,
  parseWithZod422,
  toCustomTemplateDto,
} from "@/server/customTemplates";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Params) {
  try {
    const user = await requireAdmin();
    const { id: rawId } = await params;
    const id = assertTemplateUuid(rawId);

    let rawBody: unknown = {};
    const bodyText = await request.text();
    if (bodyText.trim().length > 0) {
      try {
        rawBody = JSON.parse(bodyText);
      } catch {
        throw new ApiError(400, "Invalid JSON body");
      }
    }

    const input = parseWithZod422(duplicateCustomTemplateSchema, rawBody);

    const existing = await db
      .select()
      .from(customStickerTemplates)
      .where(eq(customStickerTemplates.id, id))
      .limit(1);

    if (existing.length === 0) {
      throw new ApiError(404, "Template not found");
    }

    const original = existing[0];
    const duplicateName = (input.name || `${original.name} (Copy)`).slice(0, 120);

    const [inserted] = await db
      .insert(customStickerTemplates)
      .values({
        name: duplicateName,
        layoutConfig: structuredClone(original.layoutConfig ?? {}),
        fieldConfig: structuredClone(original.fieldConfig ?? {}),
        isPublished: false,
        createdBy: user.id,
      })
      .returning();

    return NextResponse.json({ template: toCustomTemplateDto(inserted) }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
