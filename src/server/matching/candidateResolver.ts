/**
 * Pure deterministic Sticker Candidate Resolver (Phase 5)
 *
 * Fail-closed rules:
 *  1. Only active approved mappings or exact unique identifiers may auto-confirm.
 *  2. Base-identifier prefix matches, family-key matches, and name-overlap matches
 *     MUST NEVER auto-confirm (-> needs_review unless conflict).
 *  3. Duplicate sticker identifiers in the Sticker Library MUST NEVER auto-confirm (-> conflict).
 *  4. Multiple candidates result in needs_review (or conflict) unless exactly one
 *     conclusive exact/approved non-duplicate candidate is established.
 *  5. Prefix matching strictly requires a valid identifier boundary.
 */

import { deriveFamilyKey, extractStickerBaseIdentifier } from "./engine";
import {
  compareProductWithSticker,
  matchesIdentifierBoundary,
  normIdentifierCode,
  sizesMatchBoundary,
  type ProductStickerComparisonSummary,
} from "./fieldComparator";
import type { MasterProductInput, StickerInput } from "./fieldMapper";

export type ApprovedMappingInput = {
  id: string;
  familyKey: string;
  stickerIdentifier: string;
  csvPattern: string;
  matchField: string;
  isActive: boolean;
  note?: string | null;
};

export type CandidateRuleTier =
  | "approved_mapping"
  | "exact_identifier"
  | "base_identifier"
  | "family_key"
  | "name_overlap";

export type ResolvedStickerCandidate = {
  sticker: StickerInput;
  matchReason: string;
  ruleTier: CandidateRuleTier;
  score: number;
  duplicateIdentifierCount: number;
  comparison: ProductStickerComparisonSummary;
};

const normTokens = (v?: string | null) =>
  (v ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 2 && !["the", "and", "for", "with", "frido", "ultimate"].includes(t));

function wildcardMatch(pattern: string, value: string): boolean {
  const p = normIdentifierCode(pattern);
  const v = normIdentifierCode(value);
  if (!p || !v) return false;
  if (!p.endsWith("*")) return p === v;
  return v.startsWith(p.slice(0, -1));
}

function applyFailClosedCandidateStatus(
  baseComparison: ProductStickerComparisonSummary,
  ruleTier: CandidateRuleTier,
  duplicateIdentifierCount: number,
  totalCandidates: number,
  conclusiveUniqueExact: boolean
): ProductStickerComparisonSummary {
  const reasons = [...baseComparison.blockingReasons];
  let overallStatus = baseComparison.overallStatus;

  if (duplicateIdentifierCount > 1) {
    reasons.push(
      `Sticker identifier ${baseComparison.stickerIdentifier} appears on ${duplicateIdentifierCount} reference documents.`
    );
    overallStatus = "conflict";
  }

  if (ruleTier === "base_identifier" || ruleTier === "family_key" || ruleTier === "name_overlap") {
    reasons.push(
      `Match tier "${ruleTier.replace(/_/g, " ")}" requires manual confirmation before approval.`
    );
    if (overallStatus === "confirmed") {
      overallStatus = "needs_review";
    }
  }

  if (totalCandidates > 1 && !conclusiveUniqueExact) {
    reasons.push(
      `${totalCandidates} candidate sticker templates matched this SKU; ambiguity must be reviewed.`
    );
    if (overallStatus === "confirmed") {
      overallStatus = "needs_review";
    }
  }

  return {
    ...baseComparison,
    overallStatus,
    blockingReasons: Array.from(new Set(reasons)),
  };
}

export function resolveStickerCandidates(
  product: MasterProductInput,
  stickers: StickerInput[],
  mappings: ApprovedMappingInput[] = []
): ResolvedStickerCandidate[] {
  const code = normIdentifierCode(product.productCode);
  const scan = normIdentifierCode(product.scanIdentifier);
  const codeBase = extractStickerBaseIdentifier(code);
  const scanBase = extractStickerBaseIdentifier(scan);
  const codeFamily = deriveFamilyKey(code);
  const scanFamily = deriveFamilyKey(scan);
  const productTokens = new Set(normTokens(product.name));

  // Count duplicate sticker identifiers across the entire Sticker Library
  const duplicateCounts = new Map<string, number>();
  for (const s of stickers) {
    const key = normIdentifierCode(s.stickerIdentifier);
    duplicateCounts.set(key, (duplicateCounts.get(key) ?? 0) + 1);
  }

  const activeMappings = mappings.filter((m) => m.isActive);
  const mappedIds = new Set(
    activeMappings
      .filter((m) => {
        const src = m.matchField === "scan_identifier" ? scan : code;
        return wildcardMatch(m.csvPattern, src);
      })
      .map((m) => normIdentifierCode(m.stickerIdentifier))
  );

  const rawMatches: Array<{
    sticker: StickerInput;
    matchReason: string;
    ruleTier: CandidateRuleTier;
    score: number;
    dupCount: number;
    baseComparison: ProductStickerComparisonSummary;
  }> = [];

  for (const sticker of stickers) {
    const sId = normIdentifierCode(sticker.stickerIdentifier);
    const sBase = extractStickerBaseIdentifier(sId);
    const sFamily = deriveFamilyKey(sId);
    const storedFamily = normIdentifierCode(sticker.familyKey);
    const dupCount = duplicateCounts.get(sId) ?? 1;

    let ruleTier: CandidateRuleTier | null = null;
    let matchReason = "";
    let score = 0;

    const matchesFamily = (targetFamily: string, targetCode: string) =>
      Boolean(
        (targetFamily &&
          targetFamily.length >= 4 &&
          (sFamily === targetFamily || storedFamily === targetFamily)) ||
          (targetCode &&
            ((storedFamily.length >= 4 && matchesIdentifierBoundary(targetCode, storedFamily)) ||
              (sFamily.length >= 4 && matchesIdentifierBoundary(targetCode, sFamily))))
      );

    if (mappedIds.has(sId)) {
      ruleTier = "approved_mapping";
      matchReason = "Explicit human-approved product mapping";
      score = 1000;
    } else if ((code && sId === code) || (scan && sId === scan)) {
      ruleTier = "exact_identifier";
      matchReason = "Exact sticker identifier match";
      score = 900;
    } else if (
      sBase &&
      sBase.length >= 4 &&
      ((code && matchesIdentifierBoundary(code, sBase)) ||
        (scan && matchesIdentifierBoundary(scan, sBase)) ||
        (codeBase && codeBase === sBase) ||
        (scanBase && scanBase === sBase))
    ) {
      ruleTier = "base_identifier";
      matchReason = `Base identifier prefix "${sBase}" matches product code`;
      score = 700 + sBase.length;
    } else if (matchesFamily(codeFamily, code) || matchesFamily(scanFamily, scan)) {
      ruleTier = "family_key";
      matchReason = `Shared product family key (${storedFamily || codeFamily || scanFamily})`;
      score = 500;
    } else if (productTokens.size > 0) {
      const sTokens = normTokens(`${sticker.productName} ${sticker.commonName ?? ""}`);
      const overlap = sTokens.filter((t) => productTokens.has(t));
      if (overlap.length >= 2) {
        ruleTier = "name_overlap";
        matchReason = `Product name token overlap (${overlap.slice(0, 3).join(", ")})`;
        score = 200 + overlap.length * 10;
      }
    }

    if (!ruleTier) continue;

    // Reward exact variant alignment (size & colour) as deterministic tie-breaker
    if (product.size && sticker.sizeVariant && sizesMatchBoundary(product.size, sticker.sizeVariant)) {
      score += 40;
    }
    if (
      product.color &&
      sticker.colorVariant &&
      product.color.trim().toLowerCase() === sticker.colorVariant.trim().toLowerCase()
    ) {
      score += 20;
    }

    rawMatches.push({
      sticker,
      matchReason,
      ruleTier,
      score,
      dupCount,
      baseComparison: compareProductWithSticker(product, sticker),
    });
  }

  rawMatches.sort((a, b) => b.score - a.score);
  const sliced = rawMatches.slice(0, 10);

  // Only conclusively established when there is a single unambiguous exact/approved match
  const exactOrApproved = sliced.filter(
    (m) => (m.ruleTier === "approved_mapping" || m.ruleTier === "exact_identifier") && m.dupCount === 1
  );
  const conclusiveUniqueExact = exactOrApproved.length === 1 && sliced.length === 1;

  return sliced.map((entry) => ({
    sticker: entry.sticker,
    matchReason: entry.matchReason,
    ruleTier: entry.ruleTier,
    score: entry.score,
    duplicateIdentifierCount: entry.dupCount,
    comparison: applyFailClosedCandidateStatus(
      entry.baseComparison,
      entry.ruleTier,
      entry.dupCount,
      sliced.length,
      conclusiveUniqueExact
    ),
  }));
}

/**
 * Evaluate the final match decision across resolved candidates for a SKU.
 * Used by POST /api/sku-matches so multiple/ambiguous candidates never auto-confirm.
 */
export function evaluateSkuMatchDecision(
  candidates: ResolvedStickerCandidate[],
  selectedStickerId?: string | null
): {
  selectedCandidate: ResolvedStickerCandidate | null;
  status: "confirmed" | "needs_review" | "conflict" | "unmatched";
  conflictWarnings: string[];
  reviewReason: string | null;
} {
  if (candidates.length === 0) {
    return {
      selectedCandidate: null,
      status: "unmatched",
      conflictWarnings: [],
      reviewReason: "No sticker template matched this SKU.",
    };
  }

  const selectedCandidate = selectedStickerId
    ? candidates.find((c) => c.sticker.id === selectedStickerId) ?? candidates[0]
    : candidates[0];

  let status: "confirmed" | "needs_review" | "conflict" = selectedCandidate.comparison.overallStatus;

  // Multiple candidates force at least needs_review (or conflict if any conflict warning)
  if (candidates.length > 1 && status === "confirmed") {
    status = "needs_review";
  }

  const conflictWarnings = selectedCandidate.comparison.rows
    .filter((r) => r.status === "MISMATCH" && r.reason)
    .map((r) => r.reason!);

  if (selectedCandidate.duplicateIdentifierCount > 1) {
    conflictWarnings.push(
      `Duplicate sticker identifier ${selectedCandidate.sticker.stickerIdentifier} exists on ${selectedCandidate.duplicateIdentifierCount} library documents.`
    );
    status = "conflict";
  }

  const reviewReason =
    status === "confirmed"
      ? null
      : selectedCandidate.comparison.blockingReasons[0] ??
        conflictWarnings[0] ??
        "Manual attribute verification required.";

  return {
    selectedCandidate,
    status,
    conflictWarnings: Array.from(new Set(conflictWarnings)),
    reviewReason,
  };
}
