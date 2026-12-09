import { NextRequest } from "next/server";
import { apiErrorResponse, ApiError, requireUser } from "@/server/auth";
import { confirmExcelImportChunk } from "@/server/excelImport";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    const user = await requireUser();
    let body: {
      sessionId?: string;
      resolutions?: Record<string, "skip" | "use_incoming">;
      chunkSize?: number;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      throw new ApiError(400, "Invalid JSON payload");
    }

    if (!body.sessionId || typeof body.sessionId !== "string") {
      throw new ApiError(400, "Missing sessionId");
    }

    const result = await confirmExcelImportChunk({
      sessionId: body.sessionId,
      resolutions: body.resolutions,
      chunkSize: body.chunkSize,
      user,
    });

    return Response.json(result);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
