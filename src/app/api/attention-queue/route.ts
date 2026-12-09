import { NextRequest } from "next/server";
import { apiErrorResponse, ApiError, requireUser } from "@/server/auth";
import {
  getAttentionQueueData,
  updateAttentionQueueResolution,
  type AttentionIssueType,
  type AttentionResolutionStatus,
} from "@/server/attentionQueue";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    await requireUser();
    const issueType = request.nextUrl.searchParams.get("issueType")?.trim() ?? "all";
    const status = request.nextUrl.searchParams.get("status")?.trim() ?? "open";
    const q = request.nextUrl.searchParams.get("q")?.trim().toLowerCase() ?? "";

    const data = await getAttentionQueueData();
    const filtered = data.items.filter((item) => {
      if (issueType !== "all" && item.issueType !== issueType) return false;
      if (status !== "all" && item.resolutionStatus !== status) return false;
      if (q) {
        const hay = `${item.entityKey} ${item.title} ${item.source} ${item.reason}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return Response.json({
      items: filtered,
      counts: data.counts,
    });
  } catch (error) {
    return apiErrorResponse(error);
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const user = await requireUser();
    let body: {
      issueKey?: string;
      issueType?: AttentionIssueType;
      entityType?: "master_product" | "sticker_reference" | "workbook_session" | "vendor_cml";
      entityKey?: string;
      status?: AttentionResolutionStatus;
      note?: string;
    };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      throw new ApiError(400, "Invalid JSON body");
    }

    if (!body.issueKey || !body.issueType || !body.entityType || !body.entityKey || !body.status) {
      throw new ApiError(400, "Missing required attention queue update fields");
    }
    if (!["open", "deferred", "resolved"].includes(body.status)) {
      throw new ApiError(400, "Invalid status; expected open, deferred, or resolved");
    }

    const updated = await updateAttentionQueueResolution({
      issueKey: body.issueKey,
      issueType: body.issueType,
      entityType: body.entityType,
      entityKey: body.entityKey,
      status: body.status,
      note: body.note,
      user,
    });

    return Response.json({ ok: true, resolution: updated });
  } catch (error) {
    return apiErrorResponse(error);
  }
}
