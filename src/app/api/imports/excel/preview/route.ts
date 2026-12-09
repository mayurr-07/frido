import { NextRequest } from "next/server";
import { apiErrorResponse, ApiError, requireUser } from "@/server/auth";
import { previewExcelImport } from "@/server/excelImport";

export const dynamic = "force-dynamic";
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

export async function POST(request: NextRequest) {
  try {
    const user = await requireUser();
    const form = await request.formData();
    const file = form.get("file");

    if (!(file instanceof File)) {
      throw new ApiError(400, "No Excel workbook file uploaded");
    }
    if (!file.name.toLowerCase().endsWith(".xlsx")) {
      throw new ApiError(400, "Unsupported file type. Upload an .xlsx workbook.");
    }
    if (file.size === 0) {
      throw new ApiError(400, "Uploaded file is empty");
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      throw new ApiError(413, "File exceeds the 15 MB upload limit");
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const result = await previewExcelImport({
      fileBuffer: bytes,
      filename: file.name,
      fileSize: file.size,
      user,
    });

    return Response.json(result);
  } catch (error) {
    return apiErrorResponse(error);
  }
}
