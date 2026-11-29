"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import { Lock, Mail, ArrowRight, ShieldCheck } from "lucide-react";
import { FridoLogo } from "@/components/shared/FridoLogo";

export default function LoginPage() {
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const payload = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (!res.ok) {
        setError(payload?.error ?? "Sign-in failed. Check your credentials.");
        return;
      }
      router.push("/");
      router.refresh();
    } catch {
      setError("Network error while signing in.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-[#FAFAF8] px-4 py-12">
      <div className="w-full max-w-md rounded-2xl border border-[#EAEAE7] bg-white p-8 shadow-sm">
        <div className="mb-6 flex items-center justify-between">
          <FridoLogo />
          <span className="inline-flex items-center gap-1 rounded-full border border-[#EAEAE7] bg-[#FAFAF8] px-2.5 py-1 text-[11px] font-medium text-[#666666]">
            <ShieldCheck className="h-3.5 w-3.5 text-[#16834A]" />
            Protected Workspace
          </span>
        </div>

        <h1 className="text-xl font-semibold tracking-tight text-[#171717]">
          Sign in to Frido Intelligence
        </h1>
        <p className="mt-1.5 text-xs text-[#666666]">
          Compliance attribute editing and Sticker Library metadata updates require an authenticated{" "}
          <span className="font-mono font-semibold text-[#171717]">super_admin</span> session.
        </p>

        {error && (
          <div className="mt-4 rounded-xl border border-[#F6C8C8] bg-[#FDECEC] px-3.5 py-2.5 text-xs text-[#B93838]">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-6 space-y-4">
          <div>
            <label htmlFor="login-email" className="block text-xs font-medium text-[#171717]">
              Corporate Email
            </label>
            <div className="relative mt-1.5">
              <Mail className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#929292]" />
              <input
                id="login-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@myfrido.com"
                className="w-full rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] py-2 pl-9 pr-3 text-sm text-[#171717] placeholder:text-[#929292] focus:border-[#171717] focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label htmlFor="login-password" className="block text-xs font-medium text-[#171717]">
              Password
            </label>
            <div className="relative mt-1.5">
              <Lock className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-[#929292]" />
              <input
                id="login-password"
                type="password"
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter your password"
                className="w-full rounded-xl border border-[#EAEAE7] bg-[#FAFAF8] py-2 pl-9 pr-3 text-sm text-[#171717] placeholder:text-[#929292] focus:border-[#171717] focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#171717] px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-[#2E2E2E] disabled:opacity-50"
          >
            {submitting ? "Signing in..." : "Sign in"}
            <ArrowRight className="h-4 w-4" />
          </button>
        </form>
      </div>
    </div>
  );
}
