"use client";

import React from "react";
import { cn } from "@/lib/utils";

interface StatCardProps {
  title: string;
  value: string | number;
  supportingText: string;
  icon: React.ComponentType<{ className?: string }>;
  trendLabel?: string;
  accent?: "neutral" | "success" | "warning" | "danger" | "yellow";
  onClick?: () => void;
  active?: boolean;
}

export function StatCard({
  title,
  value,
  supportingText,
  icon: Icon,
  trendLabel,
  accent = "neutral",
  onClick,
  active = false,
}: StatCardProps) {
  const iconCls =
    accent === "success"
      ? "bg-[#EAF5EE] text-[#16834A] border-[#CBE7D5]"
      : accent === "warning"
      ? "bg-[#FFF6DF] text-[#B67C0A] border-[#F3DFAB]"
      : accent === "danger"
      ? "bg-[#FDECEC] text-[#DC4545] border-[#F6C8C8]"
      : accent === "yellow"
      ? "bg-[#FCD10C]/20 text-[#171717] border-[#FCD10C]/50"
      : "bg-[#F5F5F2] text-[#171717] border-[#EAEAE7]";

  const barCls =
    accent === "success"
      ? "bg-[#16834A]"
      : accent === "warning"
      ? "bg-[#D99A16]"
      : accent === "danger"
      ? "bg-[#DC4545]"
      : accent === "yellow"
      ? "bg-[#FCD10C]"
      : "bg-[#171717]";

  const pillCls =
    accent === "success"
      ? "bg-[#EAF5EE] text-[#16834A] border-[#CBE7D5]"
      : accent === "warning"
      ? "bg-[#FFF6DF] text-[#926200] border-[#F3DFAB]"
      : accent === "danger"
      ? "bg-[#FDECEC] text-[#B93838] border-[#F6C8C8]"
      : "bg-[#F5F5F2] text-[#525252] border-[#EAEAE7]";

  const formattedValue = typeof value === "number" ? value.toLocaleString("en-IN") : value;
  const Comp = onClick ? "button" : "div";

  return (
    <Comp
      type={onClick ? "button" : undefined}
      onClick={onClick}
      className={cn(
        "group relative flex w-full flex-col justify-between overflow-hidden rounded-2xl border bg-white p-5 text-left transition-all duration-150",
        active
          ? "border-[#171717] ring-1 ring-[#171717]"
          : "border-[#EAEAE7] hover:border-[#DCDCD7] hover:shadow-[0_6px_20px_rgba(23,23,23,0.04)]",
        onClick && "cursor-pointer"
      )}
    >
      <span
        aria-hidden="true"
        className={cn("absolute inset-x-0 top-0 h-[2.5px] opacity-85", barCls)}
      />

      <div className="flex items-start justify-between gap-3">
        <span className="text-[12.5px] font-medium text-[#666666]">{title}</span>
        <span
          className={cn(
            "flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] border transition-transform duration-150 group-hover:scale-[1.03]",
            iconCls
          )}
        >
          <Icon className="h-4 w-4" aria-hidden="true" />
        </span>
      </div>

      <div className="mt-3.5 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1.5">
        <span className="text-[26px] leading-none font-semibold tracking-tight text-[#171717] tabular-nums">
          {formattedValue}
        </span>
        {trendLabel && (
          <span
            className={cn(
              "inline-flex max-w-full items-center truncate rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums",
              pillCls
            )}
            title={trendLabel}
          >
            {trendLabel}
          </span>
        )}
      </div>

      <p className="mt-2.5 text-[11.5px] leading-snug text-[#666666]">{supportingText}</p>
    </Comp>
  );
}
