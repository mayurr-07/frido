import { NextRequest } from "next/server";
import { apiErrorResponse, requireUser } from "@/server/auth";
import {
  buildExcelSessionCsvReport,
  getExcelImportSession,
} from "@/server/excelImport";

export const dynamic = "force-dynamic";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ sessionId: string }> }
) {
  try {
    await requireUser();
    const { sessionId } = await params;
    const format = request.nextUrl.searchParams.get("format")?.toLowerCase();

    if (format === "csv") {
      const report = await buildExcelSessionCsvReport({ sessionId });
      return new Response(report.csv, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${report.filename.replace(/"/g, "")}"`,
        },
      });
    }

    const session = await getExcelImportSession({ sessionId });
    return Response.json(session);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
