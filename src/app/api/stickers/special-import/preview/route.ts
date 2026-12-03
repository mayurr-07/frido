import { and, asc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { stickerReferences, vendorCmlRecords } from "@/db/schema";
import { apiErrorResponse, ApiError, requireAdmin } from "@/server/auth";
import { normalizeIdentifierKeys } from "@/server/dbLocks";
import { extractMultiVariantDocx } from "@/server/docx/extract";
import { VENDOR_CML_ENTRIES, type VendorCmlEntryInput } from "@/lib/vendorCml";

export const dynamic = "force-dynamic";

const MAX_DOCX_BYTES = 20 * 1024 * 1024;

export async function POST(request: Request) {
  try {
    await requireAdmin();
    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    const vendorsRaw = form?.get("vendorsJson");

    if (!(file instanceof File)) {
      throw new ApiError(422, "Attach a Word document in the 'file' field");
    }
    if (!file.name.toLowerCase().endsWith(".docx")) {
      throw new ApiError(422, "Only .docx sticker documents are supported");
    }
    if (file.size === 0) {
      throw new ApiError(422, "The uploaded Word document is empty");
    }
    if (file.size > MAX_DOCX_BYTES) {
      throw new ApiError(413, "Document exceeds the 20 MB size limit");
    }

    let vendors: Array<VendorCmlEntryInput & { id?: string }> = [];
    if (typeof vendorsRaw === "string" && vendorsRaw.trim()) {
      try {
        const parsed = JSON.parse(vendorsRaw);
        if (Array.isArray(parsed) && parsed.length > 0) {
          vendors = parsed;
        }
      } catch {
        throw new ApiError(422, "Invalid vendorsJson payload");
      }
    }

    if (vendors.length === 0) {
      const dbVendors = await db
        .select()
        .from(vendorCmlRecords)
        .orderBy(asc(vendorCmlRecords.serialNo));
      vendors =
        dbVendors.length > 0
          ? dbVendors.map((v) => ({
              id: v.id,
              serialNo: v.serialNo,
              vendorName: v.vendorName,
              cmlNumber: v.cmlNumber,
              complianceType: v.complianceType,
              isStandard: v.isStandard,
              complianceYear: v.complianceYear,
              complianceCategory: v.complianceCategory,
              verificationStatus:
                v.verificationStatus === "needs_verification"
                  ? "needs_verification"
                  : "verified",
              verificationNote: v.verificationNote,
            }))
          : [...VENDOR_CML_ENTRIES];
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const extraction = await extractMultiVariantDocx(buffer, file.name, vendors);

    const normalizedIdentifiers = normalizeIdentifierKeys(
      extraction.variants.map((v) => v.stickerIdentifier)
    );
    const existingRows =
      normalizedIdentifiers.length > 0
        ? await db
            .select({
              id: stickerReferences.id,
              stickerIdentifier: stickerReferences.stickerIdentifier,
              documentId: stickerReferences.documentId,
            })
            .from(stickerReferences)
            .where(
              and(
                eq(stickerReferences.status, "active"),
                sql`upper(pg_catalog.btrim(${stickerReferences.stickerIdentifier})) IN (${sql.join(
                  normalizedIdentifiers.map((key) => sql`${key}`),
                  sql`, `
                )})`
              )
            )
        : [];

    const existingMap = new Map(
      existingRows.map((r) => [r.stickerIdentifier.trim().toUpperCase(), r])
    );

    const variantsWithExisting = extraction.variants.map((v) => {
      const found = existingMap.get(v.stickerIdentifier.trim().toUpperCase());
      return {
        ...v,
        alreadyExistsInLibrary: Boolean(found),
        existingStickerId: found?.id ?? null,
      };
    });

    return Response.json({
      ok: true,
      preview: {
        ...extraction,
        variants: variantsWithExisting,
      },
      vendors,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
