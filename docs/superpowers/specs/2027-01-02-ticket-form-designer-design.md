# Ticket form designer: design

Approved in conversation on 2 January 2027.

**Why.** Staff raise tickets in a form whose built-in fields are fixed and whose own fields (Wallet ID, phone number) always come last. The workspace admin needs to add, edit, remove and place fields from Settings.

**Goals.** In Settings > Ticket form, one screen to: add, edit and remove fields; drag every field, built-in or own, into named sections at half or full width; hide built-in fields; make built-in fields required; keep a default layout and an optional one per ticket type. The New ticket form uses it wherever it opens.

**Non-goals.** Rearranging the Details panel of an existing ticket. Renaming built-in fields. New field kinds. Conditional logic beyond the ticket type.

**Rules**
- Nothing reaches staff until Save. Save is all or nothing. Reset goes back to the original form.
- Removing a field takes it off the form and keeps its data; it waits under "Not on the form". Old tickets still show their answers.
- Type, Customer and Summary move but cannot be removed.
- A field's kind is fixed once saved.
- A hidden field is never required and sends its default.
- Phones show one column.
- Permission: the existing `tickets.configure-form`.
- On an existing ticket, own fields follow the same sections, order and widths. Any answer whose field is off the form still shows.
- Ticket types the workspace added itself can have a layout and can scope a field (today only the seven built-in ones can).

**Approaches**
1. *One layout document per ticket type (chosen).* A JSON layout in its own table, pointing at field ids. Fields stay where they are, so values and the Jira mapping are untouched, and no stored layout means today's form.
2. Position, width and section columns on each field. Simpler, but built-in fields have no row and a field could not sit differently per type.
3. Reuse the incident form builder. It edits versioned, multi-language public questionnaires; fitting tickets to it would change how ticket answers are stored.

**My calls.** Required for an own field applies in every layout (it already lives on the field); required for a built-in one is set per layout. A field added while editing one type's layout is limited to that type. A new field missing from a saved layout appears at the end, so it can never silently vanish.
