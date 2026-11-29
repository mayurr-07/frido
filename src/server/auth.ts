import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { cache } from "react";
import { cookies, headers } from "next/headers";
import { and, asc, eq, gt } from "drizzle-orm";
import { db } from "@/db";
import { sessions, users } from "@/db/schema";
import { ApiError } from "@/server/errors";

export const SESSION_COOKIE = "frido_session";
const SESSION_TTL_DAYS = 7;

export type SessionUser = {
  id: string;
  email: string;
  displayName: string;
  jobTitle: string | null;
  role: "super_admin" | "employee";
  preferences: Record<string, unknown>;
};

export { ApiError, apiErrorResponse } from "@/server/errors";

export function assertEnv() {
  const missing: string[] = [];
  if (!process.env.DATABASE_URL) missing.push("DATABASE_URL");
  if (missing.length > 0) {
    throw new ApiError(500, `Missing required environment variable(s): ${missing.join(", ")}`);
  }
}

import { hashPassword, verifyPassword } from "@/lib/password";
export { hashPassword, verifyPassword };

/* ---------------------------------------------------------------- sessions */
function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function createSession(userId: string): Promise<void> {
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 24 * 60 * 60 * 1000);

  await db.insert(sessions).values({
    userId,
    tokenHash: hashToken(token),
    expiresAt,
  });

  const hdrs = await headers();
  const proto = hdrs.get("x-forwarded-proto")?.toLowerCase();
  const host = (hdrs.get("x-forwarded-host") || hdrs.get("host") || "").toLowerCase();
  const isLocalHost =
    host.startsWith("127.0.0.1") ||
    host.startsWith("localhost") ||
    host.startsWith("[::1]");
  const isLocalHttp = proto === "http" || isLocalHost;

  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production" && !isLocalHttp,
    path: "/",
    expires: expiresAt,
  });
}

export async function destroySession(): Promise<void> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) {
    await db.delete(sessions).where(eq(sessions.tokenHash, hashToken(token)));
  }
  jar.delete(SESSION_COOKIE);
}

const loadSessionUser = cache(async (): Promise<SessionUser | null> => {
  assertEnv();
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;

  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      jobTitle: users.jobTitle,
      role: users.role,
      preferences: users.preferences,
      isActive: users.isActive,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.tokenHash, hashToken(token)), gt(sessions.expiresAt, new Date())))
    .limit(1);

  const row = rows[0];
  if (!row || !row.isActive) return null;
  return {
    id: row.id,
    email: row.email,
    displayName: row.displayName,
    jobTitle: row.jobTitle,
    role: row.role,
    preferences: row.preferences ?? {},
  };
});

/**
 * Development single-user fallback (NON-PRODUCTION ONLY, NEVER SUPER_ADMIN).
 *
 * Authentication is strictly enforced whenever `NODE_ENV === "production"` or `AUTH_REQUIRED === "1"`.
 * Even when single-user fallback is active in non-production environments, unauthenticated callers
 * ONLY ever resolve to a read-only `employee` identity — NEVER `super_admin`.
 * Privileged admin mutations (`requireAdmin`) require an authenticated `super_admin` session.
 */
const loadFallbackUser = cache(async (): Promise<SessionUser | null> => {
  if (isAuthEnforced()) return null;
  assertEnv();
  const rows = await db
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      jobTitle: users.jobTitle,
      role: users.role,
      preferences: users.preferences,
    })
    .from(users)
    .where(and(eq(users.isActive, true), eq(users.role, "employee")))
    .orderBy(asc(users.createdAt))
    .limit(1);

  const row = rows[0];
  if (row) {
    return {
      id: row.id,
      email: row.email,
      displayName: row.displayName,
      jobTitle: row.jobTitle,
      role: "employee",
      preferences: row.preferences ?? {},
    };
  }

  // If no employee user exists in non-production local setup, create a standard least-privilege employee.
  try {
    const [created] = await db
      .insert(users)
      .values({
        email: "ops@myfrido.com",
        passwordHash: hashPassword("Frido@2026"),
        displayName: "Priya Nair",
        jobTitle: "Packaging & Compliance Executive",
        role: "employee",
        preferences: {},
      })
      .returning();

    if (created) {
      return {
        id: created.id,
        email: created.email,
        displayName: created.displayName,
        jobTitle: created.jobTitle,
        role: "employee",
        preferences: created.preferences ?? {},
      };
    }
  } catch (err) {
    console.error("[auth] failed to auto-provision non-privileged workspace user:", err);
  }

  return null;
});

export function isAuthEnforced(): boolean {
  return process.env.NODE_ENV === "production" || process.env.AUTH_REQUIRED === "1";
}

export async function getSessionUser(): Promise<SessionUser | null> {
  try {
    return await loadSessionUser();
  } catch (error) {
    console.error("[auth] session lookup failed", error);
    return null;
  }
}

export async function requireUser(): Promise<SessionUser> {
  const sessionUser = await getSessionUser();
  if (sessionUser) return sessionUser;

  if (isAuthEnforced()) throw new ApiError(401, "Authentication required");

  const fallback = await loadFallbackUser();
  if (!fallback) {
    throw new ApiError(
      503,
      "Workspace not initialised: no active users found. Run `npx tsx src/db/seed.ts` to create the workspace owner."
    );
  }
  return fallback;
}

/** Which identity the workspace is operating as, for the bootstrap payload. */
export async function getWorkspaceIdentity(): Promise<{
  user: SessionUser;
  authMode: "single_user" | "session";
}> {
  const sessionUser = await getSessionUser();
  if (sessionUser) return { user: sessionUser, authMode: "session" };
  return { user: await requireUser(), authMode: "single_user" };
}

export async function requireAdmin(): Promise<SessionUser> {
  const user = await requireUser();
  if (user.role !== "super_admin") {
    throw new ApiError(403, "This action requires the SUPER_ADMIN role");
  }
  return user;
}

