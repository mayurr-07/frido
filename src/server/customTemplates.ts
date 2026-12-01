import { z } from "zod";
import type { CustomStickerTemplateRow } from "@/db/schema";
import { ApiError } from "@/server/errors";

export const CUSTOM_TEMPLATES_LIST_LIMIT = 200;
export const CUSTOM_TEMPLATE_MAX_FIELDS = 50;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const templateLayoutSchema = z
  .object({
    widthMm: z.number().finite().min(20, "widthMm must be at least 20 mm").max(500, "widthMm must be at most 500 mm"),
    heightMm: z.number().finite().min(20, "heightMm must be at least 20 mm").max(500, "heightMm must be at most 500 mm"),
    sampleSku: z.string().trim().max(120).optional(),
  })
  .strict();

export const templateFieldEntrySchema = z
  .object({
    label: z.string().trim().min(1, "Field label is required").max(120),
    sourceType: z.enum(["master", "static"]).optional(),
    sourceKey: z.string().trim().min(1).max(120).optional(),
    staticText: z.string().max(1000).optional(),
    visible: z.boolean().optional(),
    required: z.boolean().optional(),
    x: z.number().finite().min(0).max(500),
    y: z.number().finite().min(0).max(500),
    fontSize: z.number().finite().min(4).max(72),
    fontWeight: z.enum(["normal", "semibold", "bold"]),
    align: z.enum(["left", "center", "right"]),
    value: z.string().max(1000).optional(),
    order: z.number().int().min(0).max(200).optional(),
  })
  .strict();

export const templateFieldConfigSchema = z
  .record(z.string().trim().min(1).max(120), templateFieldEntrySchema)
  .refine(
    (fields) => Object.keys(fields).length <= CUSTOM_TEMPLATE_MAX_FIELDS,
    `At most ${CUSTOM_TEMPLATE_MAX_FIELDS} fields are allowed per template`
  );

export const createCustomTemplateSchema = z
  .object({
    name: z.string().trim().min(1, "Template name is required").max(120),
    layoutConfig: templateLayoutSchema.optional().default({ widthMm: 60, heightMm: 40 }),
    fieldConfig: templateFieldConfigSchema.optional().default({}),
    isPublished: z.boolean().optional().default(false),
  })
  .strict();

export const updateCustomTemplateSchema = z
  .object({
    name: z.string().trim().min(1, "Template name is required").max(120).optional(),
    layoutConfig: templateLayoutSchema.optional(),
    fieldConfig: templateFieldConfigSchema.optional(),
    isPublished: z.boolean().optional(),
  })
  .strict()
  .refine((val) => Object.keys(val).length > 0, "At least one updatable field is required");

export const duplicateCustomTemplateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
  })
  .strict();

export function assertTemplateUuid(id: string): string {
  const trimmed = id.trim();
  if (!UUID_REGEX.test(trimmed)) {
    throw new ApiError(400, "Invalid template ID");
  }
  return trimmed;
}

export function parseWithZod422<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    throw new ApiError(422, firstIssue?.message ?? "Invalid template payload", parsed.error.flatten());
  }
  return parsed.data;
}

export function toCustomTemplateDto(row: CustomStickerTemplateRow) {
  return {
    id: row.id,
    name: row.name,
    layoutConfig: row.layoutConfig,
    fieldConfig: row.fieldConfig,
    isPublished: row.isPublished,
    createdAt: row.createdAt?.toISOString() ?? null,
    updatedAt: row.updatedAt?.toISOString() ?? null,
  };
}
