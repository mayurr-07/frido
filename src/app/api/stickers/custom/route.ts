/**
 * GET  /api/stickers/custom -> list custom templates (admin: all, employee: published only, bounded)
 * POST /api/stickers/custom -> create a new custom template (super_admin only)
 */
import { NextRequest, NextResponse } from "next/server";
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { customStickerTemplates } from "@/db/schema";
import { apiErrorResponse, ApiError, requireAdmin, requireUser } from "@/server/auth";
import {
  CUSTOM_TEMPLATES_LIST_LIMIT,
  createCustomTemplateSchema,
  parseWithZod422,
  toCustomTemplateDto,
} from "@/server/customTemplates";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const user = await requireUser();
    const baseQuery = db
      .select()
      .from(customStickerTemplates);

    const rows =
      user.role === "super_admin"
        ? await baseQuery
            .orderBy(desc(customStickerTemplates.createdAt))
            .limit(CUSTOM_TEMPLATES_LIST_LIMIT)
        : await baseQuery
            .where(eq(customStickerTemplates.isPublished, true))
            .orderBy(desc(customStickerTemplates.createdAt))
            .limit(CUSTOM_TEMPLATES_LIST_LIMIT);

    return NextResponse.json({ templates: rows.map(toCustomTemplateDto) });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireAdmin();
    let rawBody: unknown;
    try {
      rawBody = await request.json();
    } catch {
      throw new ApiError(400, "Invalid JSON body");
    }

    const input = parseWithZod422(createCustomTemplateSchema, rawBody);

    const inserted = await db
      .insert(customStickerTemplates)
      .values({
        name: input.name,
        layoutConfig: input.layoutConfig,
        fieldConfig: input.fieldConfig,
        isPublished: input.isPublished,
        createdBy: user.id,
      })
      .returning();

    return NextResponse.json({ template: toCustomTemplateDto(inserted[0]) }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
