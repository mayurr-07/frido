"use client";

import { useCallback, useEffect, useRef } from "react";

/**
 * Guarantees a single click on Print invokes `window.print()` at most once
 * per print cycle (clears automatically on `afterprint` or a fallback timeout).
 */
export function usePrintTrigger() {
  const printingRef = useRef(false);

  useEffect(() => {
    const handleAfterPrint = () => {
      printingRef.current = false;
    };
    window.addEventListener("afterprint", handleAfterPrint);
    return () => {
      printingRef.current = false;
      window.removeEventListener("afterprint", handleAfterPrint);
    };
  }, []);

  return useCallback(() => {
    if (printingRef.current) return;
    printingRef.current = true;
    try {
      window.print();
    } finally {
      window.setTimeout(() => {
        printingRef.current = false;
      }, 1500);
    }
  }, []);
}
