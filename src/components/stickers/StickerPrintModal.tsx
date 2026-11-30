"use client";

import React, { useMemo, useState } from "react";
import { Printer, Settings2, X } from "lucide-react";
import type { StickerReference } from "@/types/frido";
import { OfficialStickerCard } from "./OfficialStickerCard";
import { PrintPortal } from "@/components/shared/PrintPortal";
import { usePrintTrigger } from "@/lib/usePrintTrigger";

export interface PrintStickerItem {
  sticker: StickerReference;
  copies?: number;
}

interface StickerPrintModalProps {
  open: boolean;
  onClose: () => void;
  items: PrintStickerItem[];
  title?: string;
}

type PaperPreset = "A4" | "Letter" | "Custom";
type LayoutMode = "two_per_page" | "one_per_page";

export function StickerPrintModal({
  open,
  onClose,
  items,
  title = "Print Product Stickers",
}: StickerPrintModalProps) {
  const triggerPrint = usePrintTrigger();

  const [copyOverrides, setCopyOverrides] = useState<Record<string, number>>({});
  const [layoutMode, setLayoutMode] = useState<LayoutMode>("two_per_page");
  const [paperPreset, setPaperPreset] = useState<PaperPreset>("A4");
  const [widthMm, setWidthMm] = useState<number>(176);
  const [heightMm, setHeightMm] = useState<number>(118);

  const resolvedItems = useMemo(() => {
    return items.map((item) => {
      const defaultCopies = Math.max(
        1,
        Math.min(100, item.copies ?? item.sticker.defaultPrintCopies ?? 2)
      );
      const count = Math.max(
        0,
        Math.min(100, copyOverrides[item.sticker.id] ?? defaultCopies)
      );
      return {
        sticker: item.sticker,
        copies: count,
      };
    });
  }, [items, copyOverrides]);

  const expandedCopies = useMemo(() => {
    const flat: Array<{ key: string; sticker: StickerReference; copyNumber: number }> = [];
    for (const item of resolvedItems) {
      for (let c = 1; c <= item.copies; c++) {
        flat.push({
          key: `${item.sticker.id}::copy-${c}`,
          sticker: item.sticker,
          copyNumber: c,
        });
      }
    }
    return flat;
  }, [resolvedItems]);

  const pagedCopies = useMemo(() => {
    const perPage = layoutMode === "two_per_page" ? 2 : 1;
    const pages: Array<typeof expandedCopies> = [];
    for (let i = 0; i < expandedCopies.length; i += perPage) {
      pages.push(expandedCopies.slice(i, i + perPage));
    }
    return pages;
  }, [expandedCopies, layoutMode]);

  if (!open) return null;

  const setAllCopies = (n: number) => {
    const clamped = Math.max(1, Math.min(100, n));
    const next: Record<string, number> = {};
    for (const item of items) {
      next[item.sticker.id] = clamped;
    }
    setCopyOverrides(next);
  };

  const applyPaperPreset = (preset: PaperPreset) => {
    setPaperPreset(preset);
    if (preset === "A4") {
      setWidthMm(176);
      setHeightMm(118);
    } else if (preset === "Letter") {
      setWidthMm(182);
      setHeightMm(112);
    }
  };

  const renderPages = (compactPreview: boolean) =>
    pagedCopies.map((pageCards, pageIdx) => (
      <div
        key={`print-page-${pageIdx}`}
        className={[
          "official-sticker-print-page mx-auto bg-white",
          compactPreview
            ? "rounded-xl border border-[#DCDCD7] p-5 shadow-xs"
            : "p-0",
          pageIdx < pagedCopies.length - 1 ? "print:break-after-page" : "",
        ].join(" ")}
      >
        <div
          className={[
            "flex flex-col items-center justify-start",
            layoutMode === "two_per_page" ? "gap-5" : "gap-0",
          ].join(" ")}
        >
          {pageCards.map((entry) => (
            <div key={entry.key} className="w-full flex justify-center">
              <OfficialStickerCard
                sticker={entry.sticker}
                widthMm={compactPreview ? undefined : widthMm}
                heightMm={compactPreview ? undefined : heightMm}
                compact={layoutMode === "two_per_page"}
              />
            </div>
          ))}
        </div>
      </div>
    ));

  return (
    <>
      <div
        className="fixed inset-0 z-50 bg-black/45 backdrop-blur-xs print:hidden"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        className="fixed inset-x-3 top-[3vh] z-50 mx-auto flex max-h-[94vh] max-w-5xl flex-col overflow-hidden rounded-2xl border border-[#EAEAE7] bg-white shadow-2xl print:hidden"
        role="dialog"
        aria-modal="true"
        aria-label={title}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#EAEAE7] bg-[#FAFAF8] px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-[#171717]">{title}</h2>
            <p className="mt-0.5 text-xs text-[#666666]">
              {expandedCopies.length} total sticker copy(ies) across {pagedCopies.length}{" "}
              {layoutMode === "two_per_page" ? "2-per-page" : "1-per-page"} sheet(s) · Save as PDF or print directly
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={expandedCopies.length === 0}
              onClick={triggerPrint}
              className="inline-flex items-center gap-1.5 rounded-[9px] bg-[#171717] px-4 py-2 text-xs font-semibold text-white hover:bg-[#080808] disabled:opacity-50"
            >
              <Printer className="h-3.5 w-3.5 text-[#FCD10C]" />
              Print / Save PDF ({expandedCopies.length})
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close print preview"
              className="rounded-lg p-1.5 text-[#666666] hover:bg-[#EAEAE7] hover:text-[#171717]"
            >
              <X className="h-4.5 w-4.5" />
            </button>
          </div>
        </div>

        {/* Body split: Left Print Settings + Per-Variant Copies | Right Visual Sheet Preview */}
        <div className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-12">
          {/* Controls */}
          <div className="space-y-4 overflow-y-auto border-b border-[#EAEAE7] bg-white p-4 lg:col-span-4 lg:border-r lg:border-b-0">
            <div className="flex items-center gap-2 text-xs font-semibold text-[#171717]">
              <Settings2 className="h-3.5 w-3.5" />
              Page &amp; Sticker Arrangement
            </div>

            <div className="space-y-2 text-xs">
              <label className="block font-medium text-[#525252]">Page Arrangement</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setLayoutMode("two_per_page")}
                  aria-pressed={layoutMode === "two_per_page"}
                  className={[
                    "rounded-lg border px-2.5 py-2 text-left text-xs font-medium transition-colors",
                    layoutMode === "two_per_page"
                      ? "border-[#171717] bg-[#171717] text-white"
                      : "border-[#EAEAE7] bg-[#FAFAF8] text-[#171717]",
                  ].join(" ")}
                >
                  2 Stickers / Page
                </button>
                <button
                  type="button"
                  onClick={() => setLayoutMode("one_per_page")}
                  aria-pressed={layoutMode === "one_per_page"}
                  className={[
                    "rounded-lg border px-2.5 py-2 text-left text-xs font-medium transition-colors",
                    layoutMode === "one_per_page"
                      ? "border-[#171717] bg-[#171717] text-white"
                      : "border-[#EAEAE7] bg-[#FAFAF8] text-[#171717]",
                  ].join(" ")}
                >
                  1 Sticker / Page
                </button>
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <label className="block font-medium text-[#525252]">Paper &amp; Size Preset</label>
              <div className="grid grid-cols-3 gap-1.5">
                {(["A4", "Letter", "Custom"] as PaperPreset[]).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => applyPaperPreset(preset)}
                    className={[
                      "rounded-lg border px-2 py-1.5 text-[11px] font-medium",
                      paperPreset === preset
                        ? "border-[#171717] bg-[#FCD10C]/30 text-[#171717]"
                        : "border-[#EAEAE7] bg-[#FAFAF8] text-[#666666]",
                    ].join(" ")}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2 pt-1">
                <label className="block text-[11px] text-[#666666]">
                  Width (mm)
                  <input
                    type="number"
                    min={60}
                    max={210}
                    value={widthMm}
                    onChange={(e) => {
                      setPaperPreset("Custom");
                      setWidthMm(Math.max(60, Math.min(210, Number(e.target.value) || 176)));
                    }}
                    className="mt-1 w-full rounded-lg border border-[#EAEAE7] px-2.5 py-1 text-xs font-medium text-[#171717]"
                  />
                </label>
                <label className="block text-[11px] text-[#666666]">
                  Min Height (mm)
                  <input
                    type="number"
                    min={60}
                    max={280}
                    value={heightMm}
                    onChange={(e) => {
                      setPaperPreset("Custom");
                      setHeightMm(Math.max(60, Math.min(280, Number(e.target.value) || 118)));
                    }}
                    className="mt-1 w-full rounded-lg border border-[#EAEAE7] px-2.5 py-1 text-xs font-medium text-[#171717]"
                  />
                </label>
              </div>
            </div>

            <div className="border-t border-[#EAEAE7] pt-3">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-[#171717]">Copies per Variant</span>
                <div className="flex items-center gap-1">
                  {[1, 2, 4].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setAllCopies(preset)}
                      className="rounded border border-[#EAEAE7] bg-[#FAFAF8] px-2 py-0.5 text-[10.5px] font-medium text-[#171717] hover:bg-[#F0F0ED]"
                    >
                      All ×{preset}
                    </button>
                  ))}
                </div>
              </div>

              <div className="mt-2.5 max-h-[300px] space-y-2 overflow-y-auto pr-1">
                {resolvedItems.map(({ sticker, copies }) => (
                  <div
                    key={sticker.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-mono text-[11px] font-semibold text-[#171717]">
                        {sticker.stickerIdentifier}
                      </p>
                      <p className="truncate text-[10.5px] text-[#666666]">
                        {sticker.sizeVariant ?? sticker.dimensions ?? sticker.productName}
                      </p>
                    </div>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      aria-label={`Copies for ${sticker.stickerIdentifier}`}
                      value={copies}
                      onChange={(e) => {
                        const val = Math.max(0, Math.min(100, Number(e.target.value) || 0));
                        setCopyOverrides((prev) => ({ ...prev, [sticker.id]: val }));
                      }}
                      className="w-16 rounded-lg border border-[#DCDCD7] bg-white px-2 py-1 text-center text-xs font-semibold text-[#171717] tabular-nums"
                    />
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* Live Sheet Preview */}
          <div className="overflow-y-auto bg-[#F0F0ED] p-5 lg:col-span-8">
            {pagedCopies.length === 0 ? (
              <div className="flex h-64 items-center justify-center rounded-xl border border-dashed border-[#DCDCD7] bg-white text-xs text-[#666666]">
                Set copy count &gt; 0 to preview sticker sheets.
              </div>
            ) : (
              <div className="space-y-6">{renderPages(true)}</div>
            )}
          </div>
        </div>
      </div>

      {/* Dedicated Chromium / PDF Print Portal */}
      <PrintPortal>
        <div className="official-sticker-print-root">{renderPages(false)}</div>
      </PrintPortal>
    </>
  );
}
