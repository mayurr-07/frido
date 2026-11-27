"use client";

/**
 * BarcodeLabel — renders a single barcode label SVG using JsBarcode.
 *
 * JsBarcode is loaded lazily and cached at module scope so 1, 20, or 100+
 * labels render quickly without entering the Cloudflare server bundle.
 */

import React, { useEffect, useRef } from "react";

type JsBarcodeFn = typeof import("jsbarcode");
let cachedJsBarcode: JsBarcodeFn | null = null;

async function getJsBarcode(): Promise<JsBarcodeFn> {
  if (cachedJsBarcode) return cachedJsBarcode;
  const mod = await import("jsbarcode");
  const fn = ((mod as unknown as { default?: JsBarcodeFn }).default ?? mod) as JsBarcodeFn;
  cachedJsBarcode = fn;
  return fn;
}

export interface BarcodeLabelProps {
  barcodeValue: string;
  productName: string;
  mrp?: number | null;
  format?: string;
  /** Width of each individual bar (default 2) */
  width?: number;
  /** Height of the barcode bars in px (default 60) */
  height?: number;
  /** Whether to show a dashed border around the label (for print preview) */
  bordered?: boolean;
}

export function BarcodeLabel({
  barcodeValue,
  productName,
  mrp,
  format = "CODE128",
  width = 2,
  height = 60,
  bordered = false,
}: BarcodeLabelProps) {
  const svgRef = useRef<SVGSVGElement>(null);

  useEffect(() => {
    if (!svgRef.current || !barcodeValue) return;

    let cancelled = false;

    void (async () => {
      try {
        const JsBarcode = await getJsBarcode();
        if (cancelled || !svgRef.current) return;
        JsBarcode(svgRef.current, barcodeValue, {
          format,
          width,
          height,
          displayValue: true,
          fontSize: 11,
          font: "monospace",
          margin: 6,
          background: "#ffffff",
          lineColor: "#171717",
        });
      } catch (err) {
        console.warn("[BarcodeLabel] JsBarcode error:", err);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [barcodeValue, format, width, height]);

  return (
    <div
      className={[
        "barcode-label-card flex flex-col items-center rounded-lg bg-white px-3 py-2",
        bordered ? "border border-dashed border-[#DCDCD7]" : "",
      ]
        .filter(Boolean)
        .join(" ")}
      style={{ width: 220, breakInside: "avoid", pageBreakInside: "avoid" }}
    >
      <p
        className="mb-1 w-full truncate text-center text-[10px] font-semibold leading-tight text-[#171717]"
        title={productName}
      >
        {productName}
      </p>

      <svg ref={svgRef} className="max-w-full" />

      {mrp != null && (
        <p className="mt-1 text-[11px] font-bold text-[#171717]">
          MRP{" "}
          <span className="text-[#171717]">
            ₹{Number(mrp).toLocaleString("en-IN")}
          </span>
        </p>
      )}
    </div>
  );
}
