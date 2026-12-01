import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { SessionUser } from "@/server/auth";
import { ApiError, apiErrorResponse } from "@/server/errors";

const VALID_ID = "11111111-1111-4111-8111-111111111111";
const CLONE_ID = "22222222-2222-4222-8222-222222222222";

const adminUser: SessionUser = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  email: "admin@frido.in",
  displayName: "Admin User",
  jobTitle: "Catalog Owner",
  role: "super_admin",
  preferences: {},
};

const employeeUser: SessionUser = {
  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  email: "employee@frido.in",
  displayName: "Employee User",
  jobTitle: "Catalog Associate",
  role: "employee",
  preferences: {},
};

const baseRow = {
  id: VALID_ID,
  name: "Standard Price Label",
  layoutConfig: { widthMm: 60, heightMm: 40 },
  fieldConfig: {
    productName: {
      label: "Product Name",
      sourceType: "master",
      sourceKey: "productName",
      x: 6,
      y: 8,
      fontSize: 10,
      fontWeight: "normal",
      align: "left",
    },
  },
  isPublished: true,
  createdBy: adminUser.id,
  createdAt: new Date("2026-12-01T00:00:00Z"),
  updatedAt: new Date("2026-12-01T00:00:00Z"),
};

let currentUser: SessionUser | null = adminUser;

const selectLimitSpy = vi.fn();
const selectWhereSpy = vi.fn(() => ({ orderBy: vi.fn(() => ({ limit: selectLimitSpy })), limit: selectLimitSpy }));
const selectOrderBySpy = vi.fn(() => ({ limit: selectLimitSpy }));
const selectFromSpy = vi.fn(() => ({
  where: selectWhereSpy,
  orderBy: selectOrderBySpy,
}));

const insertReturningSpy = vi.fn();
const insertValuesSpy = vi.fn(() => ({ returning: insertReturningSpy }));

const updateReturningSpy = vi.fn();
const updateWhereSpy = vi.fn(() => ({ returning: updateReturningSpy }));
const updateSetSpy = vi.fn(() => ({ where: updateWhereSpy }));

const deleteReturningSpy = vi.fn();
const deleteWhereSpy = vi.fn(() => ({ returning: deleteReturningSpy }));

vi.mock("@/db", () => ({
  db: {
    select: vi.fn(() => ({ from: selectFromSpy })),
    insert: vi.fn(() => ({ values: insertValuesSpy })),
    update: vi.fn(() => ({ set: updateSetSpy })),
    delete: vi.fn(() => ({ where: deleteWhereSpy })),
  },
}));

vi.mock("@/server/auth", () => ({
  ApiError,
  apiErrorResponse,
  requireUser: vi.fn(async () => {
    if (!currentUser) throw new ApiError(401, "Authentication required");
    return currentUser;
  }),
  requireAdmin: vi.fn(async () => {
    if (!currentUser) throw new ApiError(401, "Authentication required");
    if (currentUser.role !== "super_admin") {
      throw new ApiError(403, "This action requires the SUPER_ADMIN role");
    }
    return currentUser;
  }),
}));

describe("SEC-03 & UI-07 Custom Sticker Templates RBAC, UUID, bounds & limits", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentUser = adminUser;
    selectLimitSpy.mockResolvedValue([baseRow]);
    insertReturningSpy.mockResolvedValue([baseRow]);
    updateReturningSpy.mockResolvedValue([baseRow]);
    deleteReturningSpy.mockResolvedValue([{ id: VALID_ID }]);
  });

  it("enforces Gate A Option 1 RBAC: employees can list only published templates (bounded <= 200) and cannot write or inspect unpublished drafts", async () => {
    const listMod = await import("@/app/api/stickers/custom/route");
    const itemMod = await import("@/app/api/stickers/custom/[id]/route");
    const dupMod = await import("@/app/api/stickers/custom/[id]/duplicate/route");

    currentUser = employeeUser;

    // GET list filters published rows and enforces limit(200)
    const listRes = await listMod.GET();
    expect(listRes.status).toBe(200);
    expect(selectWhereSpy).toHaveBeenCalledTimes(1);
    expect(selectLimitSpy).toHaveBeenCalledWith(200);

    // GET single published -> 200; unpublished -> 403
    const pubRes = await itemMod.GET(new NextRequest(`http://localhost/api/stickers/custom/${VALID_ID}`), {
      params: Promise.resolve({ id: VALID_ID }),
    });
    expect(pubRes.status).toBe(200);

    selectLimitSpy.mockResolvedValueOnce([{ ...baseRow, isPublished: false }]);
    const draftRes = await itemMod.GET(new NextRequest(`http://localhost/api/stickers/custom/${VALID_ID}`), {
      params: Promise.resolve({ id: VALID_ID }),
    });
    expect(draftRes.status).toBe(403);

    // POST / PUT / DELETE / duplicate all return 403 for employee
    const postRes = await listMod.POST(
      new NextRequest("http://localhost/api/stickers/custom", {
        method: "POST",
        body: JSON.stringify({ name: "Emp Draft", layoutConfig: { widthMm: 60, heightMm: 40 } }),
      })
    );
    expect(postRes.status).toBe(403);

    const putRes = await itemMod.PUT(
      new NextRequest(`http://localhost/api/stickers/custom/${VALID_ID}`, {
        method: "PUT",
        body: JSON.stringify({ name: "Modified" }),
      }),
      { params: Promise.resolve({ id: VALID_ID }) }
    );
    expect(putRes.status).toBe(403);

    const delRes = await itemMod.DELETE(
      new NextRequest(`http://localhost/api/stickers/custom/${VALID_ID}`, { method: "DELETE" }),
      { params: Promise.resolve({ id: VALID_ID }) }
    );
    expect(delRes.status).toBe(403);

    const dupRes = await dupMod.POST(
      new NextRequest(`http://localhost/api/stickers/custom/${VALID_ID}/duplicate`, { method: "POST" }),
      { params: Promise.resolve({ id: VALID_ID }) }
    );
    expect(dupRes.status).toBe(403);
  });

  it("rejects malformed UUIDs with 400 and unauthenticated requests with 401", async () => {
    const listMod = await import("@/app/api/stickers/custom/route");
    const itemMod = await import("@/app/api/stickers/custom/[id]/route");
    const dupMod = await import("@/app/api/stickers/custom/[id]/duplicate/route");

    currentUser = null;
    expect((await listMod.GET()).status).toBe(401);

    currentUser = adminUser;
    for (const badId of ["not-a-uuid", "1234", "../../admin"]) {
      const getBad = await itemMod.GET(new NextRequest(`http://localhost/api/stickers/custom/${badId}`), {
        params: Promise.resolve({ id: badId }),
      });
      expect(getBad.status).toBe(400);

      const putBad = await itemMod.PUT(
        new NextRequest(`http://localhost/api/stickers/custom/${badId}`, {
          method: "PUT",
          body: JSON.stringify({ name: "Valid" }),
        }),
        { params: Promise.resolve({ id: badId }) }
      );
      expect(putBad.status).toBe(400);

      const delBad = await itemMod.DELETE(
        new NextRequest(`http://localhost/api/stickers/custom/${badId}`, { method: "DELETE" }),
        { params: Promise.resolve({ id: badId }) }
      );
      expect(delBad.status).toBe(400);

      const dupBad = await dupMod.POST(
        new NextRequest(`http://localhost/api/stickers/custom/${badId}/duplicate`, { method: "POST" }),
        { params: Promise.resolve({ id: badId }) }
      );
      expect(dupBad.status).toBe(400);
    }
  });

  it("enforces Zod bounds (widthMm/heightMm 20..500, max 50 fields) with 422 and allows valid super_admin mutations", async () => {
    const listMod = await import("@/app/api/stickers/custom/route");
    const itemMod = await import("@/app/api/stickers/custom/[id]/route");
    const dupMod = await import("@/app/api/stickers/custom/[id]/duplicate/route");

    currentUser = adminUser;

    // Invalid widthMm (< 20 or > 500) -> 422
    const smallRes = await listMod.POST(
      new NextRequest("http://localhost/api/stickers/custom", {
        method: "POST",
        body: JSON.stringify({ name: "Too Small", layoutConfig: { widthMm: 10, heightMm: 40 } }),
      })
    );
    expect(smallRes.status).toBe(422);

    const largeRes = await listMod.POST(
      new NextRequest("http://localhost/api/stickers/custom", {
        method: "POST",
        body: JSON.stringify({ name: "Too Wide", layoutConfig: { widthMm: 501, heightMm: 40 } }),
      })
    );
    expect(largeRes.status).toBe(422);

    // > 50 fields -> 422
    const tooManyFields: Record<string, unknown> = {};
    for (let i = 0; i < 51; i++) {
      tooManyFields[`f_${i}`] = {
        label: `Field ${i}`,
        x: 6,
        y: 8,
        fontSize: 10,
        fontWeight: "normal",
        align: "left",
      };
    }
    const maxFieldsRes = await listMod.POST(
      new NextRequest("http://localhost/api/stickers/custom", {
        method: "POST",
        body: JSON.stringify({
          name: "Too Many Fields",
          layoutConfig: { widthMm: 60, heightMm: 40 },
          fieldConfig: tooManyFields,
        }),
      })
    );
    expect(maxFieldsRes.status).toBe(422);

    // Valid POST -> 201
    const okPost = await listMod.POST(
      new NextRequest("http://localhost/api/stickers/custom", {
        method: "POST",
        body: JSON.stringify({
          name: "MRP Sticker 60x40",
          layoutConfig: { widthMm: 60, heightMm: 40, sampleSku: "FRD-INS-DG-M" },
          fieldConfig: baseRow.fieldConfig,
          isPublished: false,
        }),
      })
    );
    expect(okPost.status).toBe(201);

    // Super admin GET all templates uses .limit(200) without published filter
    const adminList = await listMod.GET();
    expect(adminList.status).toBe(200);
    expect(selectWhereSpy).not.toHaveBeenCalled();
    expect(selectLimitSpy).toHaveBeenCalledWith(200);

    // Super admin GET unpublished -> 200
    selectLimitSpy.mockResolvedValueOnce([{ ...baseRow, isPublished: false }]);
    const adminDraft = await itemMod.GET(new NextRequest(`http://localhost/api/stickers/custom/${VALID_ID}`), {
      params: Promise.resolve({ id: VALID_ID }),
    });
    expect(adminDraft.status).toBe(200);

    // Duplicate -> 201 unpublished copy
    insertReturningSpy.mockResolvedValueOnce([{ ...baseRow, id: CLONE_ID, name: "Standard Price Label (Copy)", isPublished: false }]);
    const okDup = await dupMod.POST(
      new NextRequest(`http://localhost/api/stickers/custom/${VALID_ID}/duplicate`, { method: "POST" }),
      { params: Promise.resolve({ id: VALID_ID }) }
    );
    expect(okDup.status).toBe(201);
    const dupBody = (await okDup.json()) as { template: { id: string; isPublished: boolean } };
    expect(dupBody.template.isPublished).toBe(false);

    // Delete missing -> 404
    deleteReturningSpy.mockResolvedValueOnce([]);
    const missingDel = await itemMod.DELETE(
      new NextRequest(`http://localhost/api/stickers/custom/${VALID_ID}`, { method: "DELETE" }),
      { params: Promise.resolve({ id: VALID_ID }) }
    );
    expect(missingDel.status).toBe(404);
  });
});
