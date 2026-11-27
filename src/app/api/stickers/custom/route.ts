/**
 * GET  /api/stickers/custom          -> list all custom templates
 * POST /api/stickers/custom          -> create a new template
 */
import { NextRequest, NextResponse } from "next/server";
import { desc } from "drizzle-orm";
import { db } from "@/db";
import { customStickerTemplates } from "@/db/schema";
import { apiErrorResponse, ApiError, requireUser } from "@/server/auth";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireUser();
    const rows = await db
      .select()
      .from(customStickerTemplates)
      .orderBy(desc(customStickerTemplates.createdAt));

    return NextResponse.json({ templates: rows.map(toTemplate) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireUser();
    let body: {
      name?: string;
      layoutConfig?: Record<string, unknown>;
      fieldConfig?: Record<string, unknown>;
      isPublished?: boolean;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      throw new ApiError(400, "Invalid JSON body");
    }

    const name = (body.name ?? "").trim();
    if (!name) {
      throw new ApiError(400, "Template name is required");
    }

    const inserted = await db
      .insert(customStickerTemplates)
      .values({
        name,
        layoutConfig: body.layoutConfig ?? {},
        fieldConfig: body.fieldConfig ?? {},
        isPublished: Boolean(body.isPublished ?? false),
        createdBy: user.id,
      })
      .returning();

    return NextResponse.json({ template: toTemplate(inserted[0]) }, { status: 201 });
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
