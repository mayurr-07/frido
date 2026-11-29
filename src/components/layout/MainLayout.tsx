"use client";

import React, { useState } from "react";
import Link from "next/link";
import { Lock } from "lucide-react";
import { AppSidebar } from "./AppSidebar";
import { AppTopbar } from "./AppTopbar";
import { IntroLoader } from "./IntroLoader";
import { ToastContainer } from "@/components/shared/ToastContainer";
import { WorkspaceSkeleton } from "@/components/shared/WorkspaceSkeleton";
import { ErrorState } from "@/components/shared/ErrorState";
import { useFridoStore } from "@/context/FridoStoreContext";

export function MainLayout({ children }: { children: React.ReactNode }) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const { ready, error, authRequired, refresh } = useFridoStore();

  return (
    <>
      <IntroLoader />
      <div className="flex h-dvh w-full overflow-hidden bg-[#FAFAF8] text-[#171717] print:block print:h-auto print:overflow-visible">
        <AppSidebar
          collapsed={sidebarCollapsed}
          onToggleCollapse={() => setSidebarCollapsed((current) => !current)}
          mobileOpen={mobileNavOpen}
          onCloseMobile={() => setMobileNavOpen(false)}
        />
        <div className="relative z-10 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden print:block print:h-auto print:overflow-visible">
          <AppTopbar onOpenMobileNav={() => setMobileNavOpen(true)} />
          <div
            id="workspace-scroll-container"
            className="min-h-0 flex-1 overflow-y-auto overflow-x-clip print:overflow-visible"
          >
            <main className="mx-auto w-full max-w-[1440px] px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
            {!ready ? (
              <WorkspaceSkeleton />
            ) : authRequired ? (
              <div className="mx-auto mt-12 max-w-md rounded-2xl border border-[#EAEAE7] bg-white p-8 text-center shadow-sm">
                <div className="mx-auto mb-4 flex h-11 w-11 items-center justify-center rounded-full bg-[#F5F5F2] text-[#171717]">
                  <Lock className="h-5 w-5" />
                </div>
                <h2 className="text-base font-semibold text-[#171717]">Authentication required</h2>
                <p className="mt-1.5 text-xs text-[#666666]">
                  Production access requires an active Frido workspace session. Sign in to continue.
                </p>
                <div className="mt-5 flex justify-center gap-2">
                  <Link
                    href="/login"
                    className="inline-flex items-center rounded-xl bg-[#171717] px-4 py-2 text-xs font-medium text-white hover:bg-[#2E2E2E]"
                  >
                    Go to Sign in
                  </Link>
                  <button
                    type="button"
                    onClick={() => void refresh()}
                    className="inline-flex items-center rounded-xl border border-[#EAEAE7] bg-white px-4 py-2 text-xs font-medium text-[#171717] hover:bg-[#FAFAF8]"
                  >
                    Retry
                  </button>
                </div>
              </div>
            ) : error ? (
              <div className="space-y-4">
                <ErrorState
                  title="Unable to load workspace data"
                  description={error}
                  onRetry={() => void refresh()}
                />
                <p className="text-center text-xs text-[#929292]">
                  If this repeats, confirm DATABASE_URL is reachable and the seed script has run.
                </p>
              </div>
            ) : (
              children
            )}
            </main>
          </div>
        </div>
      </div>
      <ToastContainer />
    </>
  );
}
