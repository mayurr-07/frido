import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { stickerDocuments, stickerReferences } from "@/db/schema";
import { apiErrorResponse, ApiError, requireAdmin, requireUser } from "@/server/auth";
import { addStickerDocx } from "@/server/repository";

export const dynamic = "force-dynamic";

const MAX_DOCX_BYTES = 20 * 1024 * 1024;

export async function GET(request: Request) {
  try {
    await requireUser();
    const url = new URL(request.url);
    const statusParam = url.searchParams.get("status")?.trim().toLowerCase() ?? "active";
    if (statusParam !== "active" && statusParam !== "archived" && statusParam !== "all") {
      throw new ApiError(400, "Invalid status filter; expected active, archived, or all");
    }

    const baseQuery = db
      .select({
        reference: stickerReferences,
        documentName: stickerDocuments.filename,
        documentSource: stickerDocuments.source,
      })
      .from(stickerReferences)
      .innerJoin(stickerDocuments, eq(stickerReferences.documentId, stickerDocuments.id));

    const rows =
      statusParam === "all"
        ? await baseQuery.orderBy(desc(stickerReferences.updatedAt)).limit(500)
        : await baseQuery
            .where(eq(stickerReferences.status, statusParam))
            .orderBy(desc(stickerReferences.updatedAt))
            .limit(500);

    return Response.json({
      ok: true,
      stickers: rows.map((row) => ({
        ...row.reference,
        status: row.reference.status === "archived" ? "archived" : "active",
        archivedReason: row.reference.archivedReason ?? undefined,
        archivedAt: row.reference.archivedAt ? row.reference.archivedAt.toISOString() : undefined,
        mrp: row.reference.mrp ? Number(row.reference.mrp) : undefined,
        customerCareDetails: row.reference.customerCare ?? undefined,
        documentName: row.documentName,
        documentSource: row.documentSource,
        lastUpdated: row.reference.updatedAt.toISOString(),
      })),
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: Request) {
  try {
    const user = await requireAdmin();
    const form = await request.formData().catch(() => null);
    const file = form?.get("file");

    if (!(file instanceof File)) {
      throw new ApiError(422, "Attach a Word document in the 'file' field");
    }
    if (!file.name.toLowerCase().endsWith(".docx")) {
      throw new ApiError(422, "Only .docx prize sticker documents are accepted");
    }
    if (file.size === 0) throw new ApiError(422, "The uploaded document is empty");
    if (file.size > MAX_DOCX_BYTES) throw new ApiError(413, "Document exceeds the 20 MB limit");

    const buffer = Buffer.from(await file.arrayBuffer());
    const result = await addStickerDocx({
      buffer,
      filename: file.name,
      fileSize: file.size,
      user,
    });

    return Response.json({ ok: true, ...result }, { status: 201 });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
