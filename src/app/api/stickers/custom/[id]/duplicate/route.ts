/**
 * POST /api/stickers/custom/[id]/duplicate
 *
 * Clones an existing custom sticker template into a separate DB row
 * with a new UUID while preserving the original template untouched.
 */
import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { customStickerTemplates } from "@/db/schema";
import { apiErrorResponse, requireUser } from "@/server/auth";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Params) {
  try {
    const user = await requireUser();
    const { id } = await params;

    const existing = await db
      .select()
      .from(customStickerTemplates)
      .where(eq(customStickerTemplates.id, id))
      .limit(1);

    if (existing.length === 0) {
      return NextResponse.json({ error: "Template not found" }, { status: 404 });
    }

    const original = existing[0];
    let requestedName: string | undefined;
    try {
      const body = (await request.json()) as { name?: string };
      requestedName = body?.name?.trim();
    } catch {
      // Optional JSON body
    }

    const duplicateName = requestedName || `${original.name} (Copy)`;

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

    return NextResponse.json(
      {
        template: {
          id: inserted.id,
          name: inserted.name,
          layoutConfig: inserted.layoutConfig,
          fieldConfig: inserted.fieldConfig,
          isPublished: inserted.isPublished,
          createdAt: inserted.createdAt?.toISOString() ?? null,
          updatedAt: inserted.updatedAt?.toISOString() ?? null,
        },
      },
      { status: 201 }
    );
  } catch (error) {
    return apiErrorResponse(error);
  }
}
