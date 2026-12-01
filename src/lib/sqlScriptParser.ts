/**
 * Pure helpers for fail-closed staging SQL verification and statement splitting.
 */

export interface TargetIdentity {
  protocol: string;
  host: string;
  port: string;
  database: string;
}

export function parsePostgresTargetIdentity(connectionString: string): TargetIdentity {
  let parsed: URL;
  try {
    parsed = new URL(connectionString.trim());
  } catch {
    throw new Error("Invalid PostgreSQL connection URL");
  }
  if (!["postgres:", "postgresql:"].includes(parsed.protocol)) {
    throw new Error(`Unsupported protocol "${parsed.protocol}"; expected postgres:// or postgresql://`);
  }
  const host = parsed.hostname.trim().toLowerCase();
  const database = parsed.pathname.replace(/^\/+/, "").trim();
  if (!host || !database) {
    throw new Error("Connection URL must specify both hostname and database name");
  }
  return {
    protocol: parsed.protocol,
    host,
    port: parsed.port || "5432",
    database,
  };
}

export function assertIsolatedStagingTarget(options: {
  stagingUrl: string | undefined;
  forbiddenUrls: string[];
  isReadonlyFile: boolean;
  allowWrite: boolean;
  confirmStaging: boolean;
}): TargetIdentity {
  if (!options.stagingUrl || !options.stagingUrl.trim()) {
    throw new Error(
      "ABORT: STAGING_DATABASE_URL is required. Dedicated isolated staging DB must be configured before running SQL."
    );
  }

  const target = parsePostgresTargetIdentity(options.stagingUrl);

  for (const forbiddenRaw of options.forbiddenUrls) {
    if (!forbiddenRaw.trim()) continue;
    let forbidden: TargetIdentity;
    try {
      forbidden = parsePostgresTargetIdentity(forbiddenRaw);
    } catch {
      continue;
    }
    if (
      target.host === forbidden.host ||
      options.stagingUrl.trim() === forbiddenRaw.trim()
    ) {
      throw new Error(
        `ABORT: Refusing to execute against forbidden host "${target.host}" matching .env.local / non-staging endpoint.`
      );
    }
  }

  if (!options.isReadonlyFile && (!options.allowWrite || !options.confirmStaging)) {
    throw new Error(
      "ABORT: Non-readonly SQL script blocked. Pass both --allow-write and --confirm-staging after Gate sign-off."
    );
  }

  return target;
}

export function findUnresolvedPlaceholders(sql: string): string[] {
  const matches = sql.match(/<[A-Z][A-Z0-9_]{2,}>/g) ?? [];
  return Array.from(new Set(matches));
}

/**
 * Splits PostgreSQL script into executable top-level statements while respecting
 * line comments (--), block comments, single-quoted strings, and $$ / $tag$ blocks.
 */
export function splitPgSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let i = 0;
  let inLineComment = false;
  let blockCommentDepth = 0;
  let inSingleQuote = false;
  let dollarTag: string | null = null;

  const pushSlice = (endIdx: number) => {
    const raw = sql.slice(start, endIdx).trim();
    if (raw.length > 0 && !isCommentOnlySql(raw)) {
      statements.push(raw);
    }
    start = endIdx + 1;
  };

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];

    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      i += 1;
      continue;
    }

    if (blockCommentDepth > 0) {
      if (ch === "/" && next === "*") {
        blockCommentDepth += 1;
        i += 2;
        continue;
      }
      if (ch === "*" && next === "/") {
        blockCommentDepth -= 1;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }

    if (inSingleQuote) {
      if (ch === "'" && next === "'") {
        i += 2;
        continue;
      }
      if (ch === "'") {
        inSingleQuote = false;
      }
      i += 1;
      continue;
    }

    if (dollarTag !== null) {
      if (sql.startsWith(dollarTag, i)) {
        i += dollarTag.length;
        dollarTag = null;
        continue;
      }
      i += 1;
      continue;
    }

    if (ch === "-" && next === "-") {
      inLineComment = true;
      i += 2;
      continue;
    }

    if (ch === "/" && next === "*") {
      blockCommentDepth = 1;
      i += 2;
      continue;
    }

    if (ch === "'") {
      inSingleQuote = true;
      i += 1;
      continue;
    }

    if (ch === "$") {
      const rest = sql.slice(i);
      const tagMatch = rest.match(/^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/);
      if (tagMatch) {
        dollarTag = tagMatch[0];
        i += dollarTag.length;
        continue;
      }
    }

    if (ch === ";") {
      pushSlice(i);
    }

    i += 1;
  }

  if (start < sql.length) {
    pushSlice(sql.length);
  }

  return statements;
}

function isCommentOnlySql(snippet: string): boolean {
  const withoutBlock = snippet.replace(/\/\*[\s\S]*?\*\//g, "");
  const withoutLine = withoutBlock.replace(/--[^\n]*/g, "");
  return withoutLine.trim().length === 0;
}
