"use client";

/**
 * PrintPortal — renders a single isolated print root directly under `document.body`.
 *
 * Guarantees:
 * - Only one `#frido-print-portal` node is ever attached to `document.body`,
 *   even across rapid modal open/close/print cycles.
 * - Hidden on screen via `globals.css`; during `@media print`, `globals.css`
 *   hides all other `body > *` elements and resets `html, body` height/overflow
 *   so Chromium never prints modal backdrops or duplicates `position: fixed` boxes
 *   onto multiple pages.
 */

import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";

interface PrintPortalProps {
  children: React.ReactNode;
}

export const PRINT_PORTAL_ID = "frido-print-portal";

export function PrintPortal({ children }: PrintPortalProps) {
  const [host, setHost] = useState<HTMLElement | null>(null);

  useEffect(() => {
    // Reuse or replace any stale portal host cleanly so multiple modals never stack print roots.
    const existing = document.getElementById(PRINT_PORTAL_ID);
    if (existing) {
      existing.remove();
    }

    const el = document.createElement("div");
    el.id = PRINT_PORTAL_ID;
    el.setAttribute("aria-hidden", "true");
    document.body.appendChild(el);
    // Defer setting state to avoid synchronous setState inside effect warning.
    const raf = window.requestAnimationFrame(() => setHost(el));

    return () => {
      window.cancelAnimationFrame(raf);
      el.remove();
    };
  }, []);

  if (!host) return null;
  return createPortal(children, host);
}
