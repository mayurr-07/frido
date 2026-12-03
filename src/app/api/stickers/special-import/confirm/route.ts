import { NextRequest } from "next/server";
import { apiErrorResponse, requireAdmin } from "@/server/auth";
import {
  confirmSpecialStickerImport,
  type SpecialImportConfirmBody,
} from "@/server/specialImport";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const user = await requireAdmin();
    const body = (await request.json().catch(() => null)) as SpecialImportConfirmBody | null;

    const txResult = await confirmSpecialStickerImport({
      body: body as SpecialImportConfirmBody,
      user,
    });

    return Response.json({
      ok: true,
      summary: {
        pagesProcessed: body!.pagesProcessed,
        uniqueVariantsDetected: body!.variants.length,
        duplicateCopiesDetected: body!.duplicateCopiesDetected,
        vendorEntriesExtracted: Array.isArray(body!.vendors) ? body!.vendors.length : 0,
        vendorEntriesSaved: txResult.savedVendorsCount,
        recordsRequiringReview: body!.variants.filter((v) => v.extractionStatus !== "extracted").length,
        recordsSaved: txResult.savedCount,
        createdCount: txResult.createdCount,
        updatedCount: txResult.updatedCount,
      },
      vendors: txResult.savedVendors,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
