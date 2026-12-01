# Cancel & Redo an Open Daily Sheet

Owner-requested 2026-12-01. Lets staff undo a wrongly recorded or wrongly generated
**open** route sheet and do it again for the same date, van and customers.

Closed sheets and walk-in sheets are out of scope — use Void Delivery, Edit Closed
Delivery, Correction Entry or Post-Close Trip Correction there.

## 1. Actions

| Action | Endpoint | Permission | What it does |
|---|---|---|---|
| Reset sheet | `GET :id/reset-preview`, `POST :id/reset` | `daily_sheets:reset_sheet` | Reverses every recorded stop and returns it to Pending on the same sheet |
| Delete sheet | `GET :id/delete-preview`, `POST :id/delete` | `daily_sheets:delete` | Removes a sheet that carries no recorded work, so it can be generated again |
| Reopen trip | `POST :id/loads/:loadId/reopen` | `daily_sheets:reopen_trip` | Undoes the latest trip's check-in; the trip is active again |
| Delete trip | `POST :id/loads/:loadId/delete` | `daily_sheets:delete_trip` | Removes a trip and returns its stock movements |

All paths are under `/daily-sheets`. Every `POST` needs `{ "reason": "..." }` (3–500
characters). The four permissions are held by Vendor Admin through `*`; no other preset
gets them by default — grant them per role in Roles & Access.

UI: the sheet detail page shows **Reset Sheet** / **Delete Sheet** under "Cancel & redo",
and reopen / delete icons on each trip card.

Code: `apps/api-backend/src/app/modules/daily-sheet/sheet-reset.service.ts`.

## 2. Reset

- Reversed: customer balance and bottle wallet (the delivery and payment ledger rows are
  removed), deposits collected or returned at the stops, delivery issues raised by those
  records (an issue auto-resolved by one of them is reopened).
- Every touched stop returns to `PENDING`, including `VOIDED` ones. `CANCELLED` stops
  stay cancelled.
- Figures left by a rejected close request are cleared.
- **Kept:** trips, warehouse stock, expenses, crew cash, advances, vehicle checks,
  attendance, messages.
- A snapshot of the sheet, stops, ledger rows and deposit entries is stored in the
  `SHEET_RESET` audit row.

Refused (nothing changes) when: the sheet is closed or walk-in; a Cash Ledger entry or
discrepancy case exists; a customer's bottle wallet would go negative; a deposit collected
on the sheet was already refunded or used; the ledger rows do not match the stops; nothing
is recorded.

Not reversible: WhatsApp receipts and push notifications already sent. Recording again
sends a new receipt.

Deliveries need an active trip. After a reset with all trips checked in, **reopen the
latest trip** — starting another trip instead would load stock twice.

## 3. Delete sheet

Allowed only when the sheet carries no work: no recorded stop, trip, ledger row, expense,
fuel log, crew cash, advance (voided ones included), vehicle check, Cash Ledger entry,
discrepancy case, deposit, damage report, customer message, customer move (in or out),
delivery issue or repriced delivery. The preview lists every reason.

> A trip cannot start without a start-of-day vehicle check, and a vehicle check cannot be
> removed. So **a sheet that has ever run a trip can be reset but not deleted.** Merely
> recording the morning vehicle check also makes a sheet undeletable.

On delete: queued on-demand orders go back to `PLANNED` for that date and van;
rescheduled stops that generation carried forward return to `RESCHEDULED` on their earlier
sheet (`DailySheetItem.carriedFromItemId`; sheets generated before that column existed have
no link, so nothing is handed back for them — the customer is still regenerated from the
weekly schedule). Captured attendance is kept and re-pointed when the new sheet's crew is
confirmed.

Generate the sheet again from the normal Generate dialog; nothing regenerates by itself
until the nightly job.

## 4. Trips

- **Reopen:** latest trip only, no other trip running, crew confirmed. Returned, empty,
  damaged and leaked counts are taken back out of warehouse stock.
- **Delete:** refused if deliveries are recorded on the trip, or if deliveries on other
  trips depend on its load. Expenses, crew cash and advances on it become "Unassigned".
  There is no "edit loaded quantity / product" — delete the trip and start a new one.
- Both are refused if warehouse stock would go negative (e.g. empties already refilled) —
  adjust warehouse stock first.

## 5. Safety

One transaction per action; stop rows, then trip rows, then the sheet row are locked
(`FOR UPDATE`) before anything is evaluated; the audit row is written inside the same
transaction.

## 6. Deploy

1. `npx prisma migrate deploy` — `20261201000000_add_daily_sheet_item_carried_from`
   (one nullable column). Apply **before** starting the new API build.
2. Deploy API and vendor dashboard. No role seeding is needed.

## 7. Tests

- `sheet-reset.integration.spec.ts` — real Postgres, opt-in:
  `TEST_DATABASE_URL=<throwaway db> npx jest -c apps/api-backend/jest.config.cts sheet-reset.integration`
- `sheet-reset.routes.spec.ts` — permissions and validation over HTTP.
- `sheet-reset-dialogs.spec.tsx` — dashboard dialogs and trip buttons.
