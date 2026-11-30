"use client";

import React from "react";
import type { StickerReference } from "@/types/frido";
import { formatCurrency } from "@/lib/utils";

interface OfficialStickerCardProps {
  sticker: StickerReference;
  useOriginal?: boolean;
  widthMm?: number;
  heightMm?: number;
  compact?: boolean;
}

function pickField(
  sticker: StickerReference,
  useOriginal: boolean,
  key: string,
  fallback?: string | null
): string | undefined {
  if (useOriginal && sticker.originalExtracted && key in sticker.originalExtracted) {
    const val = sticker.originalExtracted[key];
    if (val === null || val === undefined || val === "") return undefined;
    return String(val);
  }
  return fallback ?? undefined;
}

/** Built-in crisp monochrome ISI mark vector fallback when embedded PNG is absent on edited/custom records */
function IsiMarkVector() {
  return (
    <svg
      viewBox="0 0 110 72"
      className="h-9 w-14 shrink-0 text-[#111111]"
      aria-label="ISI Certification Mark"
    >
      <rect
        x="3"
        y="3"
        width="104"
        height="66"
        rx="18"
        fill="none"
        stroke="currentColor"
        strokeWidth="5"
      />
      <path
        d="M22 22v28M34 22h40v8H42v7h30v13H34v-8h30v-5H34V22zm48 0v28"
        fill="none"
        stroke="currentColor"
        strokeWidth="6"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
    </svg>
  );
}

export function OfficialStickerCard({
  sticker,
  useOriginal = false,
  widthMm,
  heightMm,
  compact = false,
}: OfficialStickerCardProps) {
  const ext = (sticker.extendedMetadata ?? {}) as Record<string, unknown>;
  const isiLogoDataUrl =
    typeof ext.isiLogoDataUrl === "string" ? ext.isiLogoDataUrl : undefined;
  const isStandardDocText =
    pickField(sticker, useOriginal, "isStandard", sticker.isStandard) ??
    (typeof ext.isStandardDocText === "string" ? ext.isStandardDocText : undefined);
  const cmlNumberVal = pickField(sticker, useOriginal, "cmlNumber", sticker.cmlNumber);
  const cmlDisplay =
    !useOriginal && typeof ext.cmlDocText === "string" && cmlNumberVal && ext.cmlDocText.includes(cmlNumberVal)
      ? ext.cmlDocText
      : cmlNumberVal
      ? `C/ML – ${cmlNumberVal}`
      : undefined;

  const commonName = pickField(sticker, useOriginal, "commonName", sticker.commonName);
  const productName =
    pickField(sticker, useOriginal, "productName", sticker.productName) ?? sticker.productName;
  const netQuantity = pickField(sticker, useOriginal, "netQuantity", sticker.netQuantity);
  const colour = pickField(sticker, useOriginal, "colorVariant", sticker.colorVariant);
  const dimensions =
    pickField(sticker, useOriginal, "dimensions", sticker.dimensions) ??
    pickField(sticker, useOriginal, "sizeVariant", sticker.sizeVariant);
  const manufacturerName = pickField(
    sticker,
    useOriginal,
    "manufacturerName",
    sticker.manufacturerName
  );
  const mfgMonthYear = pickField(
    sticker,
    useOriginal,
    "manufacturingMonthYear",
    sticker.manufacturingMonthYear
  );
  const packagedBy =
    pickField(sticker, useOriginal, "packagedBy", sticker.packagedBy) ??
    pickField(sticker, useOriginal, "marketedBy", sticker.marketedBy);
  const countryOfOrigin = pickField(
    sticker,
    useOriginal,
    "countryOfOrigin",
    sticker.countryOfOrigin
  );
  const customerCare = pickField(
    sticker,
    useOriginal,
    "customerCareDetails",
    sticker.customerCareDetails
  );
  const bisUrl = pickField(
    sticker,
    useOriginal,
    "bisCertificationUrl",
    sticker.bisCertificationUrl
  );

  const rawMrpNum =
    useOriginal && sticker.originalExtracted && "mrp" in sticker.originalExtracted
      ? Number(sticker.originalExtracted.mrp)
      : sticker.mrp;
  const mrpDisplay =
    !useOriginal &&
    typeof ext.mrpRawText === "string" &&
    rawMrpNum !== undefined &&
    Number.isFinite(rawMrpNum) &&
    ext.mrpRawText.replace(/,/g, "").includes(String(Math.round(rawMrpNum)))
      ? ext.mrpRawText
      : rawMrpNum !== undefined && Number.isFinite(rawMrpNum) && rawMrpNum > 0
      ? `Rs. ${rawMrpNum.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} (Inc. of all Taxes)`
      : sticker.mrp !== undefined
      ? formatCurrency(sticker.mrp)
      : undefined;

  const hasBisBlock = Boolean(isStandardDocText || bisUrl || cmlDisplay);

  const rows: Array<{
    key: string;
    label: React.ReactNode;
    value: React.ReactNode;
  }> = [];

  if (commonName) {
    rows.push({ key: "common", label: "Common Name", value: commonName });
  }
  rows.push({ key: "product", label: "Product Name", value: productName });
  if (netQuantity) {
    rows.push({ key: "netQty", label: "Net Quantity", value: netQuantity });
  }
  if (colour) {
    rows.push({ key: "colour", label: "Colour", value: colour });
  }
  if (dimensions) {
    rows.push({ key: "dims", label: "Size/Dimensions", value: dimensions });
  }
  if (manufacturerName) {
    rows.push({
      key: "mfg",
      label: "Name of the Manufacturer",
      value: manufacturerName,
    });
  }
  if (hasBisBlock) {
    rows.push({
      key: "bis",
      label: (
        <div className="space-y-0.5 leading-tight">
          {isStandardDocText && <div className="font-bold">{isStandardDocText}</div>}
          {bisUrl && (
            <div className="text-[0.92em] font-semibold">
              For Details of BIS Certification Visit {bisUrl}
            </div>
          )}
        </div>
      ),
      value: (
        <div className="flex flex-col items-center justify-center gap-1 text-center">
          {isiLogoDataUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={isiLogoDataUrl}
              alt="ISI Mark"
              className={compact ? "h-8 w-auto object-contain" : "h-10 w-auto object-contain"}
            />
          ) : (
            <IsiMarkVector />
          )}
          {cmlDisplay && <span className="font-bold tracking-tight">{cmlDisplay}</span>}
        </div>
      ),
    });
  }
  if (mfgMonthYear) {
    rows.push({
      key: "mfgDate",
      label: "Month / Year of Manufacturing",
      value: mfgMonthYear,
    });
  }
  if (packagedBy) {
    rows.push({
      key: "packaged",
      label: "Packaged and Marketed by",
      value: <div className="whitespace-pre-line">{packagedBy}</div>,
    });
  }
  if (countryOfOrigin) {
    rows.push({
      key: "origin",
      label: "Country of Origin",
      value: countryOfOrigin,
    });
  }
  if (mrpDisplay) {
    rows.push({
      key: "mrp",
      label: "MRP",
      value: mrpDisplay,
    });
  }
  if (customerCare) {
    rows.push({
      key: "care",
      label: "Customer Care",
      value: <div className="whitespace-pre-line leading-snug">{customerCare}</div>,
    });
  }

  const inlineDimensions =
    widthMm && heightMm
      ? {
          width: `${widthMm}mm`,
          minHeight: `${heightMm}mm`,
        }
      : undefined;

  return (
    <div
      style={inlineDimensions}
      className={[
        "official-sticker-card bg-white text-[#111111] box-border break-inside-avoid",
        compact ? "text-[10.5px]" : "text-[11.5px]",
      ].join(" ")}
    >
      <table className="w-full border-collapse border border-[#171717] table-fixed">
        <colgroup>
          <col className="w-[38%]" />
          <col className="w-[62%]" />
        </colgroup>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <th
                scope="row"
                className={[
                  "border border-[#171717] text-left align-middle font-bold text-[#111111] break-words",
                  compact ? "px-2 py-1" : "px-2.5 py-1.5",
                ].join(" ")}
              >
                {row.label}
              </th>
              <td
                className={[
                  "border border-[#171717] text-left align-middle font-semibold text-[#111111] break-words",
                  compact ? "px-2 py-1" : "px-2.5 py-1.5",
                ].join(" ")}
              >
                {row.value}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
