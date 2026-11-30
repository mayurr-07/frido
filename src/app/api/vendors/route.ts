import { NextRequest } from "next/server";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { auditEvents, vendorCmlRecords } from "@/db/schema";
import { apiErrorResponse, ApiError, requireAdmin, requireUser } from "@/server/auth";
import {
  serializeVendorCmlRecord,
  VENDOR_CML_ENTRIES,
  type VendorCmlEntryInput,
} from "@/lib/vendorCml";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireUser();
    const rows = await db
      .select()
      .from(vendorCmlRecords)
      .where(eq(vendorCmlRecords.sourceLabel, "vendor_cml_table"))
      .orderBy(asc(vendorCmlRecords.serialNo));

    return Response.json({
      ok: true,
      vendors: rows.map(serializeVendorCmlRecord),
      presetVendors: VENDOR_CML_ENTRIES,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await requireAdmin();
    const rawBody = (await request.json().catch(() => null)) as {
      vendors?: VendorCmlEntryInput[];
      sourceLabel?: string;
    } | null;

    const list = rawBody?.vendors;
    if (!Array.isArray(list) || list.length === 0) {
      throw new ApiError(422, "Provide at least one vendor CML entry in 'vendors'.");
    }

    const sourceLabel = (rawBody?.sourceLabel ?? "vendor_cml_table").trim() || "vendor_cml_table";
    const now = new Date();

    const saved = await db.transaction(async (tx) => {
      const out: Array<typeof vendorCmlRecords.$inferSelect> = [];
      for (const entry of list) {
        if (!Number.isInteger(entry.serialNo) || entry.serialNo <= 0) {
          throw new ApiError(422, `Invalid S.R No "${String(entry.serialNo)}"`);
        }
        const vendorName = String(entry.vendorName ?? "").trim();
        if (!vendorName) {
          throw new ApiError(422, `S.R No ${entry.serialNo}: Vendor Name is required`);
        }

        const [row] = await tx
          .insert(vendorCmlRecords)
          .values({
            serialNo: entry.serialNo,
            vendorName,
            cmlNumber: entry.cmlNumber ?? null,
            complianceType: entry.complianceType ?? null,
            isStandard: entry.isStandard ?? null,
            complianceYear: entry.complianceYear ?? null,
            complianceCategory: entry.complianceCategory ?? null,
            sourceLabel,
            verificationStatus: entry.verificationStatus ?? "verified",
            verificationNote: entry.verificationNote ?? null,
            rawRow: {
              serialNo: String(entry.serialNo),
              vendorName,
              cmlNumber: entry.cmlNumber ?? "",
              type: entry.complianceType ?? "",
              is: entry.isStandard ?? "",
              year: entry.complianceYear ?? "",
              category: entry.complianceCategory ?? "",
            },
            createdAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [vendorCmlRecords.sourceLabel, vendorCmlRecords.serialNo],
            set: {
              vendorName,
              cmlNumber: entry.cmlNumber ?? null,
              complianceType: entry.complianceType ?? null,
              isStandard: entry.isStandard ?? null,
              complianceYear: entry.complianceYear ?? null,
              complianceCategory: entry.complianceCategory ?? null,
              verificationStatus: entry.verificationStatus ?? "verified",
              verificationNote: entry.verificationNote ?? null,
              updatedAt: now,
            },
          })
          .returning();
        out.push(row);
      }

      await tx.insert(auditEvents).values({
        actorId: user.id,
        actorName: user.displayName,
        type: "vendor_cml_table_synced",
        title: `Synced ${out.length} vendor CML records`,
        description: `Preserved S.R No 1–${out.length} from ${sourceLabel}.`,
      });

      return out;
    });

    return Response.json({
      ok: true,
      count: saved.length,
      vendors: saved.map(serializeVendorCmlRecord),
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
