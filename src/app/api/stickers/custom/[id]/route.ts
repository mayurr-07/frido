/**
 * GET    /api/stickers/custom/[id] -> get single template (employees: published only)
 * PUT    /api/stickers/custom/[id] -> update template (super_admin only)
 * DELETE /api/stickers/custom/[id] -> delete template (super_admin only)
 */
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { customStickerTemplates } from "@/db/schema";
import { apiErrorResponse, ApiError, requireAdmin, requireUser } from "@/server/auth";
import {
  assertTemplateUuid,
  parseWithZod422,
  toCustomTemplateDto,
  updateCustomTemplateSchema,
} from "@/server/customTemplates";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  try {
    const user = await requireUser();
    const { id: rawId } = await params;
    const id = assertTemplateUuid(rawId);

    const rows = await db
      .select()
      .from(customStickerTemplates)
      .where(eq(customStickerTemplates.id, id))
      .limit(1);

    if (!rows.length) {
      throw new ApiError(404, "Template not found");
    }

    const row = rows[0];
    if (user.role !== "super_admin" && !row.isPublished) {
      throw new ApiError(403, "Unpublished templates require administrator access");
    }

    return NextResponse.json({ template: toCustomTemplateDto(row) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PUT(request: NextRequest, { params }: Params) {
  try {
    await requireAdmin();
    const { id: rawId } = await params;
    const id = assertTemplateUuid(rawId);

    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      throw new ApiError(400, "Invalid JSON body");
    }

    const input = parseWithZod422(updateCustomTemplateSchema, rawBody);

    const updated = await db
      .update(customStickerTemplates)
      .set({
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.layoutConfig !== undefined ? { layoutConfig: input.layoutConfig } : {}),
        ...(input.fieldConfig !== undefined ? { fieldConfig: input.fieldConfig } : {}),
        ...(input.isPublished !== undefined ? { isPublished: input.isPublished } : {}),
        updatedAt: new Date(),
      })
      .where(eq(customStickerTemplates.id, id))
      .returning();

    if (!updated.length) {
      throw new ApiError(404, "Template not found");
    }

    return NextResponse.json({ template: toCustomTemplateDto(updated[0]) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  try {
    await requireAdmin();
    const { id: rawId } = await params;
    const id = assertTemplateUuid(rawId);

    const deleted = await db
      .delete(customStickerTemplates)
      .where(eq(customStickerTemplates.id, id))
      .returning({ id: customStickerTemplates.id });

    if (!deleted.length) {
      throw new ApiError(404, "Template not found");
    }

    return NextResponse.json({ ok: true, success: true });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
