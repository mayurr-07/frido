"use client";

/**
 * BarcodePreviewModal — shows all N barcode labels for a confirmed SKU + quantity.
 *
 * Print architecture:
 *  - On screen, labels render inside the interactive scrollable modal (`print:hidden`).
 *  - For printing, `<PrintPortal>` renders a single `.barcode-print-grid` container
 *    with exact N `<BarcodeLabel>` cards inside `#frido-print-portal` directly under
 *    `document.body`. Central `@media print` rules in `globals.css` hide everything
 *    else on the page and use inline-block card layout so multi-page runs (1, 20, 100)
 *    never produce duplicate pages or Chromium flex-wrap artifacts.
 */

import React, { useMemo } from "react";
import { X, Printer } from "lucide-react";
import { BarcodeLabel } from "./BarcodeLabel";
import { PrintPortal } from "@/components/shared/PrintPortal";
import { usePrintTrigger } from "@/lib/usePrintTrigger";
import type { ValidatedProduct } from "./SkuBarcodeFlow";

interface BarcodePreviewModalProps {
  product: ValidatedProduct;
  quantity: number;
  barcodeValue: string;
  onClose: () => void;
}

export function BarcodePreviewModal({
  product,
  quantity,
  barcodeValue,
  onClose,
}: BarcodePreviewModalProps) {
  const triggerPrint = usePrintTrigger();
  const labels = useMemo(() => Array.from({ length: quantity }, (_, i) => i), [quantity]);

  return (
    <>
      {/* Overlay */}
      <div
        className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm print:hidden"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Interactive Modal Panel (hidden during print; PrintPortal takes over) */}
      <div
        className="fixed inset-x-4 top-[5vh] z-50 mx-auto flex max-h-[90vh] max-w-4xl flex-col overflow-hidden rounded-2xl border border-[#EAEAE7] bg-white shadow-2xl print:hidden"
        role="dialog"
        aria-modal="true"
        aria-label="Barcode preview"
      >
        <div className="flex items-center justify-between border-b border-[#EAEAE7] px-5 py-3.5">
          <div>
            <h2 className="text-sm font-semibold text-[#171717]">Barcode Labels</h2>
            <p className="text-xs text-[#666666]">
              {product.productCode} · {quantity} label{quantity !== 1 ? "s" : ""} · Encodes{" "}
              <span className="font-mono font-semibold text-[#171717]">{barcodeValue}</span>
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={triggerPrint}
              className="inline-flex items-center gap-1.5 rounded-[9px] bg-[#171717] px-3.5 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#333]"
            >
              <Printer className="h-3.5 w-3.5" />
              Print
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[#666666] hover:bg-[#F5F5F2] hover:text-[#171717]"
              aria-label="Close"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-5">
          <div
            id="barcode-print-area"
            className="flex flex-wrap justify-start gap-3"
          >
            {labels.map((i) => (
              <BarcodeLabel
                key={`screen-${i}`}
                barcodeValue={barcodeValue}
                productName={product.name}
                mrp={product.mrp}
                bordered
              />
            ))}
          </div>
        </div>
      </div>

      <PrintPortal>
        <div className="barcode-print-grid">
          {labels.map((i) => (
            <BarcodeLabel
              key={`print-${i}`}
              barcodeValue={barcodeValue}
              productName={product.name}
              mrp={product.mrp}
              bordered
            />
          ))}
        </div>
      </PrintPortal>
    </>
  );
}
