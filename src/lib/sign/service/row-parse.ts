// postgres.js sql.unsafe() (Simple Query Protocol) omits type OIDs, so JSONB columns arrive as
// strings instead of parsed objects. These helpers parse them back so callers can use the rows
// as the typed interfaces they're declared with.

import type { SignTemplateVersionRow } from "../types";

export function parseVersionRow(raw: Record<string, unknown>): SignTemplateVersionRow {
  const parse = <T>(v: unknown, fallback: T): T => typeof v === "string" ? JSON.parse(v) as T : (v as T) ?? fallback;
  return { ...raw, fields: parse(raw.fields, []), roles: parse(raw.roles, []), form: parse(raw.form, null), defaults: parse(raw.defaults, {}) } as unknown as SignTemplateVersionRow;
}
