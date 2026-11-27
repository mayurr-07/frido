/**
 * GET    /api/stickers/custom/[id] -> get single template
 * PUT    /api/stickers/custom/[id] -> update template
 * DELETE /api/stickers/custom/[id] -> delete template
 */
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { customStickerTemplates } from "@/db/schema";
import { apiErrorResponse, ApiError, requireUser } from "@/server/auth";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  try {
    await requireUser();
    const { id } = await params;
    const rows = await db
      .select()
      .from(customStickerTemplates)
      .where(eq(customStickerTemplates.id, id))
      .limit(1);
    if (!rows.length) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ template: toTemplate(rows[0]) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PUT(request: NextRequest, { params }: Params) {
  try {
    await requireUser();
    const { id } = await params;
    let body: {
      name?: string;
      layoutConfig?: Record<string, unknown>;
      fieldConfig?: Record<string, unknown>;
      isPublished?: boolean;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      throw new ApiError(400, "Invalid JSON");
    }

    const updated = await db
      .update(customStickerTemplates)
      .set({
        ...(body.name ? { name: body.name.trim() } : {}),
        ...(body.layoutConfig !== undefined ? { layoutConfig: body.layoutConfig } : {}),
        ...(body.fieldConfig !== undefined ? { fieldConfig: body.fieldConfig } : {}),
        ...(body.isPublished !== undefined ? { isPublished: body.isPublished } : {}),
        updatedAt: new Date(),
      })
      .where(eq(customStickerTemplates.id, id))
      .returning();

    if (!updated.length) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return NextResponse.json({ template: toTemplate(updated[0]) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  try {
    await requireUser();
    const { id } = await params;
    await db.delete(customStickerTemplates).where(eq(customStickerTemplates.id, id));
    return NextResponse.json({ success: true });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

function toTemplate(row: typeof customStickerTemplates.$inferSelect) {
  return {
    id: row.id,
    name: row.name,
    layoutConfig: row.layoutConfig,
    fieldConfig: row.fieldConfig,
    isPublished: row.isPublished,
    createdAt: row.createdAt?.toISOString() ?? null,
    updatedAt: row.updatedAt?.toISOString() ?? null,
  };
}
