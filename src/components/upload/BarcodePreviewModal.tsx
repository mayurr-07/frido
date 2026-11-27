"use client";

/**
 * BarcodePreviewModal — shows all N barcode labels for a confirmed SKU + quantity.
 *
 * Print architecture:
 *  - On screen, labels render inside the interactive scrollable modal (`print:hidden`).
 *  - For printing, a React Portal renders `#barcode-print-portal` directly under
 *    `document.body` (hidden on screen via CSS, visible during `@media print`),
 *    while `body > *:not(#barcode-print-portal)` is hidden. This avoids hiding
 *    ancestor modal/layout wrappers and allows natural multi-page pagination
 *    for large label runs (e.g. 20 or 100 labels).
 */

import React, { useCallback } from "react";
import { createPortal } from "react-dom";
import { X, Printer } from "lucide-react";
import { BarcodeLabel } from "./BarcodeLabel";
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
  const handlePrint = useCallback(() => {
    window.print();
  }, []);

  const labels = Array.from({ length: quantity }, (_, i) => i);

  const printPortal =
    typeof document !== "undefined"
      ? createPortal(
          <div id="barcode-print-portal" aria-hidden="true">
            {labels.map((i) => (
              <BarcodeLabel
                key={`print-${i}`}
                barcodeValue={barcodeValue}
                productName={product.name}
                mrp={product.mrp}
                bordered
              />
            ))}
          </div>,
          document.body
        )
      : null;

  return (
    <>
      {/* Overlay */}
      <div
        className="fixed inset-0 z-40 bg-black/40 backdrop-blur-sm print:hidden"
        onClick={onClose}
        aria-hidden
      />

      {/* Interactive Modal Panel (hidden during print; portal takes over) */}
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
              onClick={handlePrint}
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
                key={i}
                barcodeValue={barcodeValue}
                productName={product.name}
                mrp={product.mrp}
                bordered
              />
            ))}
          </div>
        </div>
      </div>

      {printPortal}

      {/* Print-only stylesheet: hides app shell & modal, prints multi-page grid */}
      <style>{`
        #barcode-print-portal {
          display: none;
        }
        @media print {
          @page {
            margin: 8mm;
          }
          body > *:not(#barcode-print-portal) {
            display: none !important;
          }
          #barcode-print-portal {
            display: flex !important;
            flex-wrap: wrap !important;
            align-content: flex-start !important;
            gap: 8px !important;
            width: 100% !important;
            padding: 0 !important;
            margin: 0 !important;
            background: #ffffff !important;
            print-color-adjust: exact !important;
            -webkit-print-color-adjust: exact !important;
          }
          #barcode-print-portal .barcode-label-card {
            break-inside: avoid !important;
            page-break-inside: avoid !important;
          }
        }
      `}</style>
    </>
  );
}
