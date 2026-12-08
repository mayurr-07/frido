import { and, asc, eq, ilike, inArray, or } from "drizzle-orm";
import { NextRequest } from "next/server";
import { db } from "@/db";
import { masterProducts, stickerReferences, vendorCmlRecords } from "@/db/schema";
import { extractCmlNumberValue } from "@/lib/vendorCml";
import { apiErrorResponse, requireUser } from "@/server/auth";

export const dynamic = "force-dynamic";

type VendorOption = {
  vendorName: string;
  cmlNumber: string | null;
  isStandard: string | null;
  verificationStatus: string;
};

function usable(value: string | null | undefined): string | null {
  const clean = value?.trim();
  if (!clean || /^(?:nill|none|n\/a|na)$/i.test(clean)) return null;
  return clean;
}

function cleanCml(value: string | null | undefined): string | null {
  const clean = usable(value);
  return clean ? extractCmlNumberValue(clean) : null;
}

export async function GET(request: NextRequest) {
  try {
    await requireUser();
    const query = request.nextUrl.searchParams.get("q")?.trim() ?? "";
    const vendorFilter = request.nextUrl.searchParams.get("vendor")?.trim().toLocaleLowerCase() ?? "";
    const conditions = [eq(masterProducts.isValid, true)];
    if (query) {
      const term = `%${query.replace(/[\\%_]/g, "\\$&")}%`;
      conditions.push(or(
        ilike(masterProducts.productCode, term),
        ilike(masterProducts.name, term),
        ilike(masterProducts.color, term)
      )!);
    }

    const products = await db
      .select({
        productCode: masterProducts.productCode,
        name: masterProducts.name,
        color: masterProducts.color,
        size: masterProducts.size,
        lengthMm: masterProducts.lengthMm,
        mrp: masterProducts.mrp,
        category: masterProducts.catalogCategory,
        rawData: masterProducts.rawData,
        cmlNumber: masterProducts.cmlNumber,
        isStandard: masterProducts.isStandard,
      })
      .from(masterProducts)
      .where(and(...conditions))
      .orderBy(asc(masterProducts.productCode))
      .limit(100);

    const codes = products.map((product) => product.productCode);
    const linkedVendors = codes.length
      ? await db
          .select({
            sku: stickerReferences.stickerIdentifier,
            vendorName: vendorCmlRecords.vendorName,
            cmlNumber: stickerReferences.cmlNumber,
            isStandard: stickerReferences.isStandard,
            verificationStatus: vendorCmlRecords.verificationStatus,
          })
          .from(stickerReferences)
          .innerJoin(vendorCmlRecords, eq(stickerReferences.vendorRecordId, vendorCmlRecords.id))
          .where(and(
            inArray(stickerReferences.stickerIdentifier, codes),
            eq(stickerReferences.status, "active")
          ))
      : [];
    const registry = await db.select({
      vendorName: vendorCmlRecords.vendorName,
      cmlNumber: vendorCmlRecords.cmlNumber,
      isStandard: vendorCmlRecords.isStandard,
      verificationStatus: vendorCmlRecords.verificationStatus,
    }).from(vendorCmlRecords).where(eq(vendorCmlRecords.sourceLabel, "vendor_cml_table"));

    const optionsBySku = new Map<string, VendorOption[]>();
    const addOption = (sku: string, option: VendorOption) => {
      const options = optionsBySku.get(sku) ?? [];
      const key = `${option.vendorName.toLowerCase()}|${option.cmlNumber ?? ""}|${option.isStandard ?? ""}`;
      if (!options.some((item) => `${item.vendorName.toLowerCase()}|${item.cmlNumber ?? ""}|${item.isStandard ?? ""}` === key)) options.push(option);
      optionsBySku.set(sku, options);
    };

    for (const row of linkedVendors) {
      addOption(row.sku, {
        vendorName: row.vendorName,
        cmlNumber: cleanCml(row.cmlNumber),
        isStandard: usable(row.isStandard),
        verificationStatus: row.verificationStatus,
      });
    }

    const vendorFilters = [...new Set(registry.map((vendor) => vendor.vendorName))].sort((a, b) => a.localeCompare(b));
    const results = products.flatMap((product) => {
      const ownCml = cleanCml(product.cmlNumber);
      if (ownCml) {
        let matches = registry.filter((vendor) => cleanCml(vendor.cmlNumber) === ownCml);
        const productStandard = usable(product.isStandard);
        if (matches.length > 1 && productStandard) {
          const standardMatches = matches.filter((vendor) => usable(vendor.isStandard)?.toLowerCase() === productStandard.toLowerCase());
          if (standardMatches.length) matches = standardMatches;
        }
        if (matches.length === 1) {
          const vendor = matches[0];
          addOption(product.productCode, {
            vendorName: vendor.vendorName,
            cmlNumber: ownCml,
            isStandard: productStandard ?? usable(vendor.isStandard),
            verificationStatus: vendor.verificationStatus,
          });
        }
      }
      const vendorOptions = optionsBySku.get(product.productCode) ?? [];
      if (vendorFilter && !vendorOptions.some((option) => option.vendorName.toLocaleLowerCase() === vendorFilter)) return [];

      const rawData = product.rawData ?? {};
      const commonName = Object.entries(rawData).find(([key, value]) =>
        /^(common\s*name|commonname)$/i.test(key.trim()) && value.trim()
      )?.[1] ?? "";
      const sizeLine = [product.size, product.lengthMm ? `Length ${product.lengthMm} mm` : null].filter(Boolean).join(" · ");

      return [{
        sku: product.productCode,
        name: product.name ?? product.productCode,
        color: product.color ?? "",
        sizeLine,
        commonName,
        category: product.category ?? "",
        mrp: product.mrp ? Number(product.mrp) : null,
        cmlNumber: product.cmlNumber,
        isStandard: product.isStandard,
        vendorOptions,
      }];
    });

    return Response.json({ products: results, vendors: vendorFilters });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
