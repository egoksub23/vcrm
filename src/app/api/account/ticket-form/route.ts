import { NextResponse } from "next/server";
import { getCurrentAccount, requireCapability, toErrorResponse } from "@/lib/auth/account";
import { MAX_DROPDOWN_OPTIONS, TICKET_FIELD_TYPES } from "@/lib/tickets/custom-fields";
import { parseLayout } from "@/lib/tickets/form-layout";
import type { TicketFieldType } from "@/types";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const SLUG = /^[a-z][a-z0-9_]{0,39}$/;

/** The own fields sent with a save, or null when one of them is not valid. */
function parseFields(raw: unknown) {
  if (!Array.isArray(raw) || raw.length > 200) return null;
  const out = [];
  for (const f of raw as Record<string, unknown>[]) {
    if (!f || typeof f.id !== "string" || !UUID.test(f.id)) return null;
    const label = typeof f.label === "string" ? f.label.trim() : "";
    if (!label || label.length > 80) return null;
    if (!TICKET_FIELD_TYPES.includes(f.field_type as TicketFieldType)) return null;
    const options = f.options ?? [];
    if (!Array.isArray(options) || options.length > MAX_DROPDOWN_OPTIONS || !options.every((o) => typeof o === "string")) return null;
    if (f.field_type === "dropdown" && options.length === 0) return null;
    const categories = f.applies_to_categories ?? [];
    if (!Array.isArray(categories) || !categories.every((c) => typeof c === "string" && SLUG.test(c))) return null;
    out.push({
      id: f.id,
      label,
      field_type: f.field_type,
      options,
      is_required: f.is_required === true,
      applies_to_categories: categories,
      is_active: f.is_active !== false,
    });
  }
  return out;
}

/** The saved layouts of the New ticket form, one per ticket type ('' = all types). */
export async function GET() {
  try {
    const ctx = await getCurrentAccount();
    const { data, error } = await ctx.supabase
      .from("ticket_form_layouts")
      .select("category, layout")
      .eq("account_id", ctx.accountId);
    if (error) {
      console.error("[GET /api/account/ticket-form] fetch error:", error);
      return NextResponse.json({ error: "Failed to load the ticket form" }, { status: 500 });
    }
    return NextResponse.json({ layouts: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}

/** Saves one type's layout (null = forget it) and the changed own fields, all or nothing. */
export async function PUT(request: Request) {
  try {
    const ctx = await requireCapability("tickets.configure-form");
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const category = body?.category;
    const layout = body?.layout === null ? null : parseLayout(body?.layout);
    const fields = parseFields(body?.fields);
    if (typeof category !== "string" || (category !== "" && !SLUG.test(category)) || (body?.layout !== null && !layout) || !fields) {
      return NextResponse.json({ error: "invalid form" }, { status: 400 });
    }
    const { error } = await ctx.supabase.rpc("save_ticket_form", {
      p_account_id: ctx.accountId,
      p_category: category,
      p_layout: layout,
      p_fields: fields,
    });
    if (error) {
      console.error("[PUT /api/account/ticket-form] save error:", error);
      return NextResponse.json({ error: "Failed to save the ticket form", code: error.code }, { status: error.code === "23505" ? 409 : 500 });
    }
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
