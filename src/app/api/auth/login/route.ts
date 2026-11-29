import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { ApiError, apiErrorResponse, createSession, verifyPassword } from "@/server/auth";

export const dynamic = "force-dynamic";

const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address"),
  password: z.string().min(1, "Password is required"),
});

export async function POST(request: Request) {
  try {
    const parsed = loginSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      throw new ApiError(422, "Invalid login credentials", parsed.error.flatten());
    }

    const email = parsed.data.email.toLowerCase();
    const rows = await db
      .select()
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    const user = rows[0];
    if (!user || !user.isActive || !verifyPassword(parsed.data.password, user.passwordHash)) {
      throw new ApiError(401, "Invalid email or password");
    }

    await createSession(user.id);

    return Response.json({
      ok: true,
      user: {
        id: user.id,
        email: user.email,
        displayName: user.displayName,
        jobTitle: user.jobTitle,
        role: user.role,
      },
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
