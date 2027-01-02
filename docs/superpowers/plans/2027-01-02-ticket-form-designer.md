# Ticket form designer Implementation Plan

**Goal:** Let an admin design the New ticket form from Settings.
**Architecture:** `ticket_form_layouts` holds one JSON layout per account and type ('' = all types). A pure module resolves it against the field definitions; the editor, the create dialog and the ticket view all render from that result. One database function saves fields and layout together.
**Tech Stack:** Next.js, Postgres, next-intl, dnd-kit, vitest.
**Spec:** `docs/superpowers/specs/2027-01-02-ticket-form-designer-design.md`

## Global Constraints
- No stored layout = exactly today's form.
- Migration number 270 (269 is taken by unmerged work); no `OWNER TO postgres`.
- Six languages: en, es, ko, ms, pt, zh. Edit message files as text, never re-serialise them.
- Permission `tickets.configure-form`, enforced in the route and by row level security.

## Review Focus
- A layout naming a deleted field: ignored.
- A field missing from a saved layout: shown at the end.
- A required field that is hidden, or Team with no teams: never blocks submitting.
- A value typed, then hidden by changing type: not sent.
- A save that fails halfway (duplicate name): nothing changes.

### Task 1: Layout rules
Files: `src/lib/tickets/form-layout.ts`, `form-layout.test.ts`.
Produces: `FormLayout {sections: {id, title, items: {key, width, required?}[]}[], hidden: string[]}`; `defaultLayout(defs)`, `pickLayout(layouts, category)`, `resolveLayout(layout, defs, category)`, `parseLayout(unknown): FormLayout | null`, `moveItem`, `removeItem`, `placeItem`, `missingBuiltins`.
- [ ] Failing tests for each Review Focus line that is pure, then implement.

### Task 2: Storage
Files: `supabase/migrations/270_ticket_form_layouts.sql`, `supabase/ci/verify-270-ticket-form-layouts.sql`, `src/app/api/account/ticket-form/route.ts`, `src/hooks/use-ticket-form.ts`.
Produces: `GET` → `{layouts}`; `PUT {category, layout|null, fields[]}`; SQL `save_ticket_form(p_account_id, p_category, p_layout, p_fields)`.
- [ ] Verify script: admin saves, agent cannot, other workspace cannot read or write, duplicate name rolls everything back.

### Task 3: Designer
Files: `src/components/settings/ticket-form-designer.tsx`, `ticket-form-settings.tsx`, `messages/*.json`.
- [ ] Add, edit, remove, drag, move with buttons, width, sections, per type, Save, Reset, leave-without-saving prompt.

### Task 4: Ticket screens
Files: `create-ticket-dialog.tsx`, `ticket-custom-fields.tsx`, `ticket-detail.tsx`, help pages.
- [ ] Create dialog renders the resolved layout; existing ticket groups own fields by section.

### Task 5: Verify
- [ ] Typecheck, lint, vitest, database checks, then use it in a browser against a local database.
