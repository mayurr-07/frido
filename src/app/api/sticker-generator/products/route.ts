import { NextRequest } from "next/server";
import { asc, eq, ilike, or } from "drizzle-orm";
import { db } from "@/db";
import { masterProducts, stickerReferences, vendorCmlRecords } from "@/db/schema";
import { apiErrorResponse, requireUser } from "@/server/auth";
import { buildGeneratorCatalogResponse } from "@/server/stickerGeneratorCatalog";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireUser();

    const q = request.nextUrl.searchParams.get("q")?.trim() ?? "";
    const vendor = request.nextUrl.searchParams.get("vendor")?.trim() ?? "";
    const category = request.nextUrl.searchParams.get("category")?.trim() ?? "all";
    const status = request.nextUrl.searchParams.get("status")?.trim() ?? "all";
    const pageRaw = Number(request.nextUrl.searchParams.get("page") ?? "1");
    const pageSizeRaw = Number(request.nextUrl.searchParams.get("pageSize") ?? "24");

    const conditions = [];
    if (q) {
      const term = `%${q.replace(/[\\%_]/g, "\\$&")}%`;
      conditions.push(
        or(
          ilike(masterProducts.productCode, term),
          ilike(masterProducts.name, term),
          ilike(masterProducts.color, term),
          ilike(masterProducts.scanIdentifier, term)
        )!
      );
    }

    const baseQuery = db
      .select({
        productCode: masterProducts.productCode,
        name: masterProducts.name,
        scanIdentifier: masterProducts.scanIdentifier,
        color: masterProducts.color,
        size: masterProducts.size,
        lengthMm: masterProducts.lengthMm,
        mrp: masterProducts.mrp,
        categoryCode: masterProducts.categoryCode,
        catalogCategory: masterProducts.catalogCategory,
        complianceCategory: masterProducts.complianceCategory,
        type: masterProducts.type,
        cmlNumber: masterProducts.cmlNumber,
        isStandard: masterProducts.isStandard,
        isValid: masterProducts.isValid,
        validationIssues: masterProducts.validationIssues,
        rawData: masterProducts.rawData,
      })
      .from(masterProducts);

    const rows =
      conditions.length > 0
        ? await baseQuery.where(conditions[0]).orderBy(asc(masterProducts.productCode))
        : await baseQuery.orderBy(asc(masterProducts.productCode));

    const codes = rows.map((row) => row.productCode);
    const linkedStickers =
      codes.length > 0
        ? await db
            .select({
              sku: stickerReferences.stickerIdentifier,
              stickerId: stickerReferences.id,
              stickerIdentifier: stickerReferences.stickerIdentifier,
              vendorName: vendorCmlRecords.vendorName,
              cmlNumber: stickerReferences.cmlNumber,
              isStandard: stickerReferences.isStandard,
              verificationStatus: vendorCmlRecords.verificationStatus,
              extractionStatus: stickerReferences.extractionStatus,
            })
            .from(stickerReferences)
            .leftJoin(vendorCmlRecords, eq(stickerReferences.vendorRecordId, vendorCmlRecords.id))
            .where(eq(stickerReferences.status, "active"))
        : [];

    const codeSet = new Set(codes.map((c) => c.toUpperCase()));
    const relevantStickers = linkedStickers.filter((s) => codeSet.has(s.sku.toUpperCase()));

    const registry = await db
      .select({
        vendorName: vendorCmlRecords.vendorName,
        cmlNumber: vendorCmlRecords.cmlNumber,
        isStandard: vendorCmlRecords.isStandard,
        verificationStatus: vendorCmlRecords.verificationStatus,
      })
      .from(vendorCmlRecords)
      .where(eq(vendorCmlRecords.sourceLabel, "vendor_cml_table"));

    const payload = buildGeneratorCatalogResponse({
      rows,
      linkedStickers: relevantStickers,
      registry,
      query: {
        q,
        vendor,
        category,
        status,
        page: Number.isFinite(pageRaw) ? pageRaw : 1,
        pageSize: Number.isFinite(pageSizeRaw) ? pageSizeRaw : 24,
      },
    });

    return Response.json(payload);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
