# RBAC — Finalized Permission Catalog (Vendor Dashboard)

**Status:** 🧊 **FROZEN (2026-07-08)** — the single source of truth for backend, frontend, middleware, guards, seeders, and the permission-management UI. Passed the 9-point verification pass. **Permission names must not change without explicit owner approval.**
**Date:** 2026-07-08

> **Amendment R1 (Phase C, owner-approved 2026-07-08):** added **`customers:view_financial`** (financial-summary + consumption views, separate from operational `customers:view`) and **`customers:update_location`** (GPS pinning, separate from general `customers:update`). This separates operational from financial customer viewing, and location updates from general editing, so drivers are not broadened to sensitive data.
> **Amendment R2 (Phase C / Batch 16, owner-approved 2026-07-08):** added **`daily_sheets:correct`** (admin-only financial correction entry, separate from `daily_sheets:update`) to preserve the `VENDOR_ADMIN`-only boundary on sheet corrections. **Totals updated: 123 permissions, 100 actions.**
> **Amendment R3 (Payroll Phase 1, owner-approved 2026-08-06):** added the new **`payroll`** resource (non-navigable — no `/dashboard/payroll` route yet), 11 actions covering the Staff Financial Ledger module: `view_all`, `ledger_create`, `ledger_approve`, `ledger_void`, `ledger_reverse`, `ledger_correct`, `salary_structure_manage`, `period_generate`, `entry_approve`, `period_lock`, `period_unlock`. `payroll:view_all` is deliberately granted to **no** default preset (override-only via `UserPermissionOverride`) per this row's distinct wording in `docs/features/staff-payroll-financial-management.md` §10 ("VENDOR_ADMIN, STAFF *(if given the permission)*" — read as override-only, unlike every other row's flat grant). A `payroll:approval_rules_manage` action and its backing CRUD endpoint were drafted alongside this work and **rejected**: no such management surface is specified anywhere in the approved planning doc, and the draft's own code comments misattributed a quote to §10 that does not exist there.

> **Amendment R4 (Payroll Phase 1, owner-approved 2026-08-06):** added **`payroll:settlement_record`** to the `payroll` resource, gating `POST /payroll/entries/:id/settlements` (and `PATCH /payroll/entries/:id/mark-settled`) — recording a full or partial payment against a locked `PayrollEntry`. Granted to `VENDOR_ADMIN` + `STAFF` by default (a flat grant, like `ledger_create`/`salary_structure_manage`/`period_generate` above, **not** override-only like `view_all`), per `docs/features/staff-payroll-financial-management.md` §10 ("Record settlement (mark paid): VENDOR_ADMIN, STAFF").

> **Amendment R5 (Crew Cash Phase 3, owner-approved 2026-08-07):** added the new **`crew_cash`** resource (non-navigable — recorded from a card on the existing Daily Sheet detail page, no dedicated route), 5 actions covering the Crew Cash Distribution extension to Payroll: `create`, `edit`, `delete`, `approve`, `view_all`. Default holders per `docs/features/crew-operational-cash-distribution.md` §11: `create` → `SALESMAN` (primary user today), `DRIVER`, `STAFF`, `VENDOR_ADMIN`; `edit`/`delete` → the entry's own creator (code-level check, not RBAC) OR `STAFF`/`VENDOR_ADMIN`; `approve` → `STAFF`, `VENDOR_ADMIN`; `view_all` → `STAFF`, `VENDOR_ADMIN` (self-view as recipient needs no permission — implicit, matching the `payroll:view_all` pattern). Unlike `payroll:view_all` (Amendment R3, override-only, granted to no default preset), `crew_cash:view_all` **is** a flat `STAFF`/`VENDOR_ADMIN` default — §11's table words every row the same flat way, with none of the distinctly-worded override-only phrasing that applies to `payroll:view_all`. **Totals updated: 149 permissions, 28 resources.**

> **Amendment R6 (Payroll Phase 4-1, owner-approved 2026-08-08):** added **`payroll:page`** to the `payroll` resource and flipped `payroll.navigable` to `true` — the vendor-dashboard `/dashboard/payroll` module (Payroll Dashboard, Employees list, Employee Financial Profile, and the Log Ledger Entry dialog) now exists, resolving the "future frontend phase adds `payroll:page`" note from Amendment R3. Sorted first in `payroll`'s action list per the "`page` sorts first" convention every other navigable resource already follows. Granted to `VENDOR_ADMIN` (wildcard) and `STAFF`/Manager (added to `MANAGER_PERMISSIONS` in `presets.ts` alongside the other flat-default payroll grants — `ledger_create`, `salary_structure_manage`, `period_generate`, `settlement_record`); the read-only `viewer` preset also inherits it automatically (every `:page` permission is a flat viewer default). `payroll` is removed from the "no action without its `:page`" exemption list in `permissions.spec.ts`/`engine.spec.ts` (only `whatsapp` and `crew_cash` remain exempt, both still genuinely routeless). **Totals updated: 150 permissions, 28 resources.**

> **Amendment R8 (Sheet Discrepancy Case, owner-approved 2026-08-18):** added the new **`sheet_discrepancies`** resource (navigable — `/dashboard/discrepancy-cases` is a dedicated review queue), 3 actions covering the resolution flow for bottle/empty/cash reconciliation gaps auto-detected by `DailySheetService.closeSheet()`: `page`, `view`, `resolve`. No `create` action — cases are exclusively system-generated at sheet-close time, never user-initiated (unlike `damage_cases:create`). `resolve` covers all three resolution outcomes (charge to driver, company loss write-off, waived) as one action rather than split per-outcome the way `damage_cases` splits `charge`/`waive`/`reverse` — the feature's requirement is a single resolution authority for all three. Default holders: `VENDOR_ADMIN` (wildcard) and `STAFF`/Manager (added to `MANAGER_PERMISSIONS` in `presets.ts`, flat default, no override-only tier the way `payroll:view_all` has). This amendment also corrects `permissions.spec.ts`'s frozen-contract constants, which had drifted out of sync since `fleet` (Amendment R7, 2026-08-10) was added without updating them — the true pre-R8 baseline was 157 permissions/28 pages/29 resources, not the 150/26/28 the file still claimed. **Totals updated: 160 permissions, 30 resources.**

> **Amendment R9 (Daily Sheet Soft Close, owner-approved 2026-08-18):** added 3 actions to the existing **`daily_sheets`** resource (no new resource, no new `:page` — already navigable): `request_close` (Driver/Salesman self-closes their own sheet — `isClosed` flips true immediately, same edit-lock as today's direct close, but the Crew Cash → Payroll Ledger sync and Sheet Discrepancy Case creation are deferred), `approve_close` (Staff/Admin approves the request — runs that deferred sync/case-creation), `reject_close` (Staff/Admin sends it back — reopens the sheet, `isClosed=false`, for the requester to fix and resubmit). The existing `close` action is unchanged — a direct Staff/Admin close still skips the review cycle entirely. Default holders: `request_close` → `DRIVER`, `SALESMAN` (added to their presets in `presets.ts`); `approve_close`/`reject_close` → `VENDOR_ADMIN` (wildcard) and `STAFF`/Manager (added to `MANAGER_PERMISSIONS` alongside the existing `close`), same tier as `close` itself. This feature also makes the end-of-day `VehicleDailyCheck` mandatory before *any* close path (direct, request, or approve) — mirrors the Fleet Phase 1 start-of-day gate on trip start (`vehicle-check.service.ts`'s `assertTripEndClear`), not a new permission (folds into the existing `daily_sheets:close`/`request_close`/`approve_close` gates). **Totals updated: 163 permissions, 30 resources.**

> **Amendment R20 (Extra Labour, owner-approved 2026-09-22):** added the new **`extra_labour`** resource (navigable — `/dashboard/extra-labour` is a dedicated page), 4 actions covering extra labour staff management and options: `page`, `view`, `create`, `manage`. Default holders: `Manager` (`page`, `view`, `create`, `manage`), `Accountant` (`page`, `view`), `Driver` (`create`), `Vendor Admin` (`*`). **Totals updated: 204 permissions, 31 pages, 35 resources.**

> **Amendment R23 (Customer Flags, owner-requested 2026-09-29):** added the new **`customer_flags`** resource (non-navigable — reached from the existing Customers screens, same reasoning as `crew_cash`/`van_cash_ledger`/`product_costs`), 2 actions: `manage_categories` (define/edit/deactivate the admin-managed `CustomerFlagCategory` catalogue — name, color, default message) and `apply` (apply a flag to a customer or resolve/remove one — one action covers both directions, same single-permission shape as `AttendanceCategory`'s create/remove). Reading a flag rides along with the existing `customers:view` grant — flags are returned as part of the customer payload (list, detail, daily-sheet delivery rows, Communication Center) wherever that already flows, so no separate `view` action was added. Default holders: `manage_categories` → `Vendor Admin` only (reaches vendors via the `*` wildcard only, no preset grants it explicitly); `apply` → `Manager`, `Accountant`, `Vendor Admin` (`*`). Existing vendors get `apply` via `PRESET_DRIFT_BACKFILLS.manager`/`.accountant`. **Totals updated: 208 permissions, 31 pages, 36 resources.**
>
> **Amendment R24 (Fleet Alert Recipients, owner-requested 2026-09-29):** added `manage_alerts` to the existing **`fleet`** resource (no new resource, no new `:page`) — manage the vendor's `FleetAlertRecipient` list, the WhatsApp numbers (e.g. owner/manager) the existing nightly document-expiry / maintenance-due sweep (`FleetNotificationService`) also alerts, alongside the in-app/FCM alert already sent to `VENDOR_ADMIN`/`STAFF` logins. Default holders: `Vendor Admin` (`*`), `Manager` (added to `MANAGER_PERMISSIONS` + a `PRESET_DRIFT_BACKFILLS.manager` catch-up for existing vendors). **Totals updated: 209 permissions, 31 pages, 36 resources.**
**Convention:** `resource:action` (canonical separator `:`). `resource:page` = reserved route/navigation permission. See [rbac-design.md](./rbac-design.md).
**Grounding:** Derived from the *actual* controller endpoints and `/dashboard/*` routes in the repo (verified 2026-07-08), not the illustrative draft in design-doc §5. **This catalog supersedes design-doc §5** — deltas are listed in §D.

> Scope reminder (locked): **vendor-dashboard only.** Customer-portal / self-service / super-admin platform surfaces are explicitly excluded (§C).

---

## A. Complete Catalog (grouped by module)

Each row: permission → the existing feature/endpoint(s) it gates. `page` sorts first in every group.

### 1. Dashboard — `dashboard` *(navigable)*
| Permission | Gates |
|---|---|
| `dashboard:page` | Open Overview (`/dashboard/overview`) & Driver Home (`/dashboard/home`) |
| `dashboard:view` | `GET /dashboard/overview`, `daily-stats`, `revenue`, `top-customers`, `route-performance`, `performance/staff` |

### 2. Users — `users` *(navigable)*
| Permission | Gates |
|---|---|
| `users:page` | Open `/dashboard/users` |
| `users:view` | `GET /users`, `GET /users/:id` |
| `users:create` | `POST /users` |
| `users:update` | `PATCH /users/:id` |
| `users:deactivate` | `PATCH /users/:id/deactivate` |
| `users:restore` | `PATCH /users/:id/reactivate` |
| `users:delete` | `DELETE /users/:id` |

*(Self-service `PATCH /users/me/change-password` needs no permission.)*

### 3. Roles & Access Control — `roles` *(navigable — new)*
| Permission | Gates |
|---|---|
| `roles:page` | Open `/dashboard/settings/roles` |
| `roles:view` | `GET /roles`, `GET /roles/:id`, `GET /permissions` |
| `roles:create` | `POST /roles` |
| `roles:update` | `PATCH /roles/:id` (rename, permission set) |
| `roles:delete` | `DELETE /roles/:id` |
| `roles:clone` | `POST /roles/:id/clone` |
| `roles:reset` | `POST /roles/:id/reset` (reset system role to preset) |
| `roles:assign` | `PATCH /users/:id/role` (assign a role to a user) |
| `roles:manage_overrides` | `PATCH /users/:id/overrides` (per-user ALLOW/DENY) |

### 4. Customers — `customers` *(navigable)*
| Permission | Gates |
|---|---|
| `customers:page` | Open `/dashboard/customers` |
| `customers:view` | `GET /customers`, `:id`, `:id/transactions`, `:id/schedule` (operational views) |
| `customers:view_financial` | `GET /customers/:id/financial-summary`, `:id/consumption` (financial/analytics views) |
| `customers:create` | `POST /customers` |
| `customers:update` | `PATCH /customers/:id` (general edit) |
| `customers:update_location` | `PATCH /customers/:id/location` (GPS pinning) |
| `customers:deactivate` | `PATCH /customers/:id/deactivate` — refuses any customer with an outstanding bottle balance or financial balance (`DEACTIVATE_BLOCKED` 409). Still-PENDING stops on open sheets are auto-cancelled, not blocked. |
| `customers:force_deactivate` | `PATCH /customers/:id/deactivate` with `{ force: true }` — write the remaining `financialBalance` off as a company loss (ADJUSTMENT `amount: -owed` + `FORCE_DEACTIVATE` audit). VENDOR_ADMIN only by default. |
| `customers:force_deactivate_bottles` | Same endpoint with `{ force: true }` — additionally write off every non-zero `BottleWallet` (one ADJUSTMENT `bottleCount: -balance` per product, wallet zeroed). Separate from `force_deactivate` so a vendor can allow a balance write-off but still require bottles to be recovered (or vice-versa). VENDOR_ADMIN only by default. |
| `customers:restore` | `PATCH /customers/:id/reactivate` |
| `customers:delete` | `DELETE /customers/:id` |
| `customers:export` | Download statement / consumption exports |
| `customers:manage_portal` | `POST` / `DELETE /customers/:id/portal-account` (enable/disable portal login) |

*(Per-customer custom prices — `POST`/`DELETE /customers/:id/custom-prices` — are gated by `pricing:update`, see module 7.)*

### 5. Orders — `orders` *(navigable)*
| Permission | Gates |
|---|---|
| `orders:page` | Open `/dashboard/orders` |
| `orders:view` | `GET /orders` |
| `orders:approve` | `PATCH /orders/:id/approve`, `POST /orders/bulk-approve` |
| `orders:reject` | `PATCH /orders/:id/reject` |
| `orders:dispatch` | `POST`/`PATCH /orders/:id/dispatch-plan`, `POST /orders/:id/dispatch-now`, `POST /orders/bulk-plan` |

*(Order **creation** is customer-portal + daily-sheet `from-order`; not an admin action.)*

### 6. Products — `products` *(navigable)*
| Permission | Gates |
|---|---|
| `products:page` | Open `/dashboard/products` |
| `products:view` | `GET /products`, `:id` |
| `products:create` | `POST /products` |
| `products:update` | `PATCH /products/:id`, `:id/toggle-active` |
| `products:delete` | `DELETE /products/:id` |

### 7. Pricing — `pricing` *(navigable)*
| Permission | Gates |
|---|---|
| `pricing:page` | Open `/dashboard/pricing` |
| `pricing:view` | `POST /customers/pricing/preview`, bulk-update status |
| `pricing:update` | `POST /customers/pricing/bulk-update`; `POST`/`DELETE /customers/:id/custom-prices/*` |

### 8. Inventory / Warehouse — `inventory` *(navigable)*
| Permission | Gates |
|---|---|
| `inventory:page` | Open `/dashboard/warehouse` (+ `/repairs`, `/summary`) |
| `inventory:view` | `GET /warehouse/stock`, `universe`, `transactions`, `repairs`, `summary` |
| `inventory:add_stock` | `POST /warehouse/opening-balance`, `fill-in`, `refill` |
| `inventory:adjust` | `POST /warehouse/adjustment` |
| `inventory:write_off` | `POST /warehouse/write-off` |
| `inventory:mark_damaged` | `POST /warehouse/mark-damaged`, `mark-leaked` |
| `inventory:manage_repairs` | `POST /warehouse/send-repair`, `PATCH /warehouse/repairs/:batchId/return` |

### 9. Payments — `payments` *(navigable)*
| Permission | Gates |
|---|---|
| `payments:page` | Open `/dashboard/payment-requests` |
| `payments:view` | `GET /payments`, `:id`, `:id/screenshot` |
| `payments:approve` | `PATCH /payments/:id/approve` |
| `payments:reject` | `PATCH /payments/:id/reject` |

### 10. Transactions — `transactions` *(navigable)*
| Permission | Gates |
|---|---|
| `transactions:page` | Open `/dashboard/transactions` |
| `transactions:view` | `GET /transactions`, `summary`, `customers/:id`, `customers/:id/summary` |
| `transactions:record_payment` | `POST /transactions/payments` |
| `transactions:adjust` | `POST /transactions/adjustments` |

### 11. Daily Sheets — `daily_sheets` *(navigable)*
| Permission | Gates |
|---|---|
| `daily_sheets:page` | Open `/dashboard/daily-sheets` (+ Driver `/history`) |
| `daily_sheets:view` | `GET /daily-sheets`, `:id`, driver stats, delivery-history, financial-summary, reconciliation-preview, invoice, receipt, notes, photo-url, loads |
| `daily_sheets:generate` | `POST /daily-sheets/generate` |
| `daily_sheets:update` | `PATCH /daily-sheets/items/:id`, `items/from-order`, `items/adhoc`, `items/correction`, upload-photo, add notes/voice |
| `daily_sheets:load_out` | `PATCH /daily-sheets/:id/load-out`, `POST /:id/loads` |
| `daily_sheets:check_in` | `PATCH /daily-sheets/:id/check-in`, `PATCH /:id/loads/:loadId/checkin` |
| `daily_sheets:close` | `POST /daily-sheets/:id/close` (direct Staff/Admin close — skips the request/approve review cycle) |
| `daily_sheets:request_close` | `POST /daily-sheets/:id/request-close` (Driver/Salesman self-close — Amendment R9) |
| `daily_sheets:approve_close` | `POST /daily-sheets/:id/approve-close` (Staff/Admin approves a self-close request — Amendment R9) |
| `daily_sheets:reject_close` | `POST /daily-sheets/:id/reject-close` (Staff/Admin rejects, reopening the sheet — Amendment R9) |
| `daily_sheets:confirm_crew` | `POST /daily-sheets/:id/confirm-crew` |
| `daily_sheets:swap_assignment` | `PATCH /daily-sheets/:id/swap-assignment` (reassign driver/van/crew) |
| `daily_sheets:bulk_import` | `POST /daily-sheets/bulk-import/(global-)preview\|confirm` |
| `daily_sheets:manage_edit_locks` | `PATCH /daily-sheets/items/:id/unlock-edit`, `request-edit`, note acknowledge |
| `daily_sheets:export` | `GET /daily-sheets/:id/export`, `:id/invoice` |
| `daily_sheets:move_customer` | `PATCH /daily-sheets/items/move` (move customer(s) to another van/sheet — Amendment R10, split out of `update`) |
| `daily_sheets:void_delivery` | `POST /daily-sheets/items/:id/void` (strike a recorded stop from the operational record — Amendment R11, owner-requested 2026-09-01) |
| `daily_sheets:edit_closed_trip` | `PATCH /daily-sheets/:id/loads/:loadId/correct-checkin` (amend a checked-in load trip's physical counts on an already-closed sheet — Amendment R12, owner-requested 2026-09-02) |
| `daily_sheets:record_walk_in` | `POST /daily-sheets/walk-in` (record a delivery made off the route pipeline — owner-requested 2026-09-04) |
| `daily_sheets:edit_closed_expense` | `PATCH /expenses/:id/correct`, `POST /expenses/:id/void`, `POST /expenses/closed` (edit / hard-delete / add an Expense row on an already-closed sheet — Amendment R13, owner-requested 2026-09-07) |
| `daily_sheets:delete` | `GET /daily-sheets/:id/delete-preview`, `POST /daily-sheets/:id/delete` (delete an open sheet that has no recorded work, so it can be generated again) |
| `daily_sheets:reset_sheet` | `GET /daily-sheets/:id/reset-preview`, `POST /daily-sheets/:id/reset` (reverse every recorded stop on an open sheet and return it to pending) |
| `daily_sheets:reopen_trip` | `POST /daily-sheets/:id/loads/:loadId/reopen` (undo the latest trip check-in on an open sheet) |
| `daily_sheets:delete_trip` | `POST /daily-sheets/:id/loads/:loadId/delete` (remove a trip from an open sheet and return its stock) |

*(Individual delivery recording lives here — there is no separate `deliveries` resource; see §D.)*

> **Amendment R11 (Void Delivery, owner-requested 2026-09-01).** New action `daily_sheets:void_delivery`, default holders **Admin + Manager** (analogous to `correct`; `MANAGER_PERMISSIONS` + a `PRESET_DRIFT_BACKFILLS.manager` catch-up for existing vendors). Voids a `COMPLETED`/`EMPTY_ONLY`/`NOT_AVAILABLE`/`RESCHEDULED`/`CANCELLED` item (not `PENDING`); for the first two the ledger effect is reversed via the existing idempotent all-zero repost, the rest are an operational hide + audit only. Allowed on a closed sheet (like Correction Entry). No new `:page` — `daily_sheets` was already navigable. Frozen total 166 → 167; non-page total 97 → 98.

> **Amendment R12 (Post-Close Trip Correction, owner-requested 2026-09-02).** New action `daily_sheets:edit_closed_trip`, default holders **Admin + Manager** (analogous to `void_delivery`; added to `MANAGER_PERMISSIONS` + a `PRESET_DRIFT_BACKFILLS.manager` catch-up for existing vendors, `manager.allow` / `salesman.deny` / `driver.deny` in the enforcement matrix mirroring `void_delivery` exactly). Gates a dedicated endpoint `PATCH /daily-sheets/:id/loads/:loadId/correct-checkin` that amends an already-checked-in load trip's physical counts (returned filled / collected empty / damaged / leaked on van) on a **closed** sheet — it does NOT relax `checkinLoad`'s own `isClosed` guard (that path stays closed-sheet-blocked). Applies the signed deltas through the same warehouse ledger (`recordCheckinCorrection`) and sheet-aggregate adjustments as a normal trip-edit; a mandatory free-text `correctionNote` is stored in the audit `after` block. Like Void Delivery, it accepts the same PDF/reconciliation divergence — the live bottle/empty recompute moves but the frozen close-time `cashExpected` and any `SheetDiscrepancyCase` rows are left untouched. No new `:page` — `daily_sheets` was already navigable. Frozen total 167 → 168; non-page total 98 → 99.

> **Amendment (Cancel & redo an open daily sheet, owner-requested 2026-12-01).** Four new actions on the existing `daily_sheets` resource: `delete`, `reset_sheet`, `reopen_trip`, `delete_trip`. All destructive, so **Vendor Admin only** by default (via `*`; no named preset, no drift backfill). No new resource or `:page`. **Totals updated: 231 permissions.** See `docs/features/daily-sheet-cancel-and-redo.md`.

> **Amendment R13 (Post-Close Expense Correction, owner-requested 2026-09-07).** New action `daily_sheets:edit_closed_expense`, default holders **Admin + Manager** (analogous to `edit_closed_trip`; added to `MANAGER_PERMISSIONS` + a `PRESET_DRIFT_BACKFILLS.manager` catch-up for existing vendors, `manager.allow` / `salesman.deny` / `driver.deny` in the enforcement matrix mirroring `void_delivery` / `edit_closed_trip` exactly). Gates three dedicated endpoints hosted on `ExpenseController` — `PATCH /expenses/:id/correct` (amend a closed-sheet Expense's mutable fields), `POST /expenses/:id/void` (**hard-delete** it — `tx.expense.delete`, the audit `before` block is the only surviving record), `POST /expenses/closed` (add a missed Expense onto a closed sheet). Each `SELECT … FOR UPDATE`-locks the row, re-asserts the sheet is still closed in-txn, increments a new marker column `DailySheet.postCloseExpenseCorrectionCount`, and writes a `CLOSED_EXPENSE_CORRECTED` / `CLOSED_EXPENSE_VOIDED` / `CLOSED_EXPENSE_ADDED` audit row carrying the mandatory free-text `correctionNote`. An Expense linked to a `FuelLog` / `VehicleServiceRecord` / `SheetDiscrepancyCase` is rejected (`ConflictException`). Like the two siblings it accepts the frozen-snapshot divergence — the close-time `cashExpected` / `cashCollected` and any `SheetDiscrepancyCase` rows are left untouched; the post-close divergence banner + hybrid cash rollups surface it. The ordinary `PATCH /expenses/:id` and `DELETE /expenses/:id` now also refuse a closed-sheet expense (previously a latent hole) and point the caller at these endpoints. No new `:page` — `daily_sheets` was already navigable. Frozen total 169 → 170; non-page total 100 → 101.

### 12. Vans — `vans` *(navigable)*
| Permission | Gates |
|---|---|
| `vans:page` | Open `/dashboard/vans` |
| `vans:view` | `GET /vans`, `:id` |
| `vans:create` | `POST /vans` |
| `vans:update` | `PATCH /vans/:id` |
| `vans:deactivate` | `PATCH /vans/:id/deactivate` |
| `vans:restore` | `PATCH /vans/:id/reactivate` |
| `vans:delete` | `DELETE /vans/:id` |
| `vans:manage_crew` | `PUT /vans/:id/default-crew` |

### 13. Routes — `routes` *(navigable)*
| Permission | Gates |
|---|---|
| `routes:page` | Open `/dashboard/routes` |
| `routes:view` | `GET /routes`, `:id` |
| `routes:create` | `POST /routes` |
| `routes:update` | `PATCH /routes/:id` |
| `routes:delete` | `DELETE /routes/:id` |

### 14. Live Tracking — `tracking` *(navigable)*
| Permission | Gates |
|---|---|
| `tracking:page` | Open `/dashboard/tracking` |
| `tracking:view` | `GET /tracking/active`, `driver/:id`, `subscribe` (SSE) |
| `tracking:report_location` | `POST /tracking/location` (driver device reports own position) |

### 15. Delivery Issues — `delivery_issues` *(navigable)*
| Permission | Gates |
|---|---|
| `delivery_issues:page` | Open `/dashboard/delivery-issues` |
| `delivery_issues:view` | `GET /delivery-issues`, `:id` |
| `delivery_issues:plan` | `PATCH /delivery-issues/:id/plan` |
| `delivery_issues:resolve` | `PATCH /delivery-issues/:id/resolve` |

### 16. Damage Cases — `damage_cases` *(navigable)*
| Permission | Gates |
|---|---|
| `damage_cases:page` | Open `/dashboard/damage-cases` **and** `/dashboard/damage-report` |
| `damage_cases:view` | `GET /damage-cases`, `:id`, `my-cases`, `:id/audit-log` |
| `damage_cases:create` | `POST /damage-cases`, `upload-photo` (driver damage-report form) |
| `damage_cases:update` | `PATCH /damage-cases/:id` |
| `damage_cases:review` | `PATCH /damage-cases/:id/review` |
| `damage_cases:charge` | `PATCH /damage-cases/:id/charge` |
| `damage_cases:waive` | `PATCH /damage-cases/:id/waive` |
| `damage_cases:reverse` | `PATCH /damage-cases/:id/reverse` |

### 17. Expenses — `expenses` *(navigable)*
| Permission | Gates |
|---|---|
| `expenses:page` | Open `/dashboard/expenses` |
| `expenses:view` | `GET /expenses`, `summary`, `:id` |
| `expenses:create` | `POST /expenses` |
| `expenses:update` | `PATCH /expenses/:id` |
| `expenses:delete` | `DELETE /expenses/:id` |

### 18. Analytics — `analytics` *(navigable)*
| Permission | Gates |
|---|---|
| `analytics:page` | Open `/dashboard/analytics` |
| `analytics:view` | `GET /analytics/financial`, `deliveries`, `customers`, `staff` |
| `analytics:export` | CSV / PDF export on analytics tabs |
| `analytics:view_margins` | COGS / Gross-Profit / Net-Profit columns and section within the Financial analytics view (Product Cost History & COGS, Amendment R18) — plain `analytics:view` is unaffected and continues to show Revenue/Expenses/`profitTotal`/`profitMargin` regardless |

### 19. Tickets — `tickets` *(navigable)*
| Permission | Gates |
|---|---|
| `tickets:page` | Open `/dashboard/tickets` |
| `tickets:view` | `GET /tickets` (admin) |
| `tickets:reply` | `PATCH /tickets/:id/reply` |

### 20. Notification Controls — `notifications` *(navigable)*
| Permission | Gates |
|---|---|
| `notifications:page` | Open `/dashboard/notification-settings` |
| `notifications:view` | `GET /notification-settings`, `GET /notifications/logs`, `logs/:id` |
| `notifications:configure` | `PATCH /notification-settings` (vendor master gate) |

*(Personal in-app bell + per-user preferences are self-service — no permission.)*

### 21. Balance Reminders — `balance_reminders` *(navigable)*
| Permission | Gates |
|---|---|
| `balance_reminders:page` | Open `/dashboard/balance-reminders` |
| `balance_reminders:view` | `GET /balance-reminders/history`, `history/:id`, `config`, `POST /preview` |
| `balance_reminders:send` | `POST /balance-reminders/send-now`, `send-targeted` (both accept `sendKind: 'reminder' \| 'statement_only' \| 'warning'` — no separate permission per kind) |
| `balance_reminders:configure` | `PUT /balance-reminders/config` (overdue-warning knobs) |
| `balance_reminders:download_statements` | `POST /balance-reminders/download-statements/preview`, `POST /balance-reminders/download-statements`, `GET .../download-statements/:jobId` and `.../:jobId/file` — download statement PDFs (ZIP) to the browser; nothing is WhatsApp-ed and no `ReminderSendLog` row is written. **Vendor Admin (`*`) only by default** (owner-requested 2026-11-20); granted to other users via role/user overrides. Frozen total 226 → 227. |

### 22. Audit Logs — `audit_logs` *(navigable)*
| Permission | Gates |
|---|---|
| `audit_logs:page` | Open `/dashboard/audit-logs` |
| `audit_logs:view` | `GET /audit`, `GET /audit/:id` |

### 23. Settings — `settings` *(navigable — container / vendor profile)*
| Permission | Gates |
|---|---|
| `settings:page` | Open the Settings section landing / vendor profile |
| `settings:view` | Read vendor profile & settings |
| `settings:update` | Update vendor profile / general settings |

*(Roles, Notifications, and Balance Reminders live under the Settings group but carry their own `:page` permissions above.)*

### 24. WhatsApp Integration — `whatsapp` *(NON-navigable — surfaced inside Settings, no dedicated route)*
| Permission | Gates |
|---|---|
| `whatsapp:view` | `GET /whatsapp/status`, `qr` |
| `whatsapp:manage` | `POST /whatsapp/logout` (+ connect / re-scan) |

### 25. Collection Policy — `collection_policy` *(navigable)*
| Permission | Gates |
|---|---|
| `collection_policy:page` | Open `/dashboard/collection-policy` |
| `collection_policy:view` | `GET /collection-policy`, `GET /collection-policy/cash` |
| `collection_policy:update` | `PATCH /collection-policy`, `PATCH /collection-policy/cash`, `GET /collection-policy/cash/impact` (prospective-settings preview, gated with update) |

### 26. Conversations — `conversations` *(navigable)*
| Permission | Gates |
|---|---|
| `conversations:page` | Open `/dashboard/communications` |
| `conversations:view` | `GET /conversations`, `:id`, `:id/messages`, `unread-count`, `GET /messages/:id/audio` |
| `conversations:create` | `PUT /conversations/for-item/:itemId` (get-or-create) |
| `conversations:send` | `POST /conversations/:id/messages`, `:id/messages/voice` |
| `conversations:acknowledge` | `PATCH /conversations/:id/read`, `PATCH /messages/:id/acknowledge` |
| `conversations:manage_status` | `PATCH /conversations/:id/status` |

### 27. Payroll — `payroll` *(navigable since Amendment R6 — `/dashboard/payroll`, its `Employees` list, and each employee's Financial Profile)*
> Viewing one's OWN payroll/ledger records needs no permission at all — enforced in code (compare the requester's `userId` to the record's owner), not RBAC, since every role must be able to see its own pay. `payroll:view_all` is only for seeing OTHER employees' records, and is override-only (see Amendment R3 above — no default preset grants it).

| Permission | Gates |
|---|---|
| `payroll:page` | Opens `/dashboard/payroll` and every sub-route under it (Page Registry longest-prefix match) — the Payroll Dashboard, Employees list, and Employee Financial Profile |
| `payroll:view_all` | View any employee's payroll/ledger (self-view needs no permission, see above) — `GET /payroll/periods/:periodId/entries`; self-scope check inside `GET /payroll/ledger-entries/employee/:userId`, `GET /payroll/salary-structures/employee/:userId(/effective)`, `GET /payroll/entries/:id/breakdown` |
| `payroll:ledger_create` | `POST /payroll/ledger-entries` |
| `payroll:ledger_approve` | `PATCH /payroll/ledger-entries/:id/approve` |
| `payroll:ledger_void` | `PATCH /payroll/ledger-entries/:id/void` (creator may also void their own entry without this permission) |
| `payroll:ledger_reverse` | `POST /payroll/ledger-entries/:id/reverse` |
| `payroll:ledger_correct` | `POST /payroll/ledger-entries/:id/correct` |
| `payroll:salary_structure_manage` | `POST /payroll/salary-structures` |
| `payroll:period_generate` | `POST /payroll/periods/open`, `POST /payroll/periods/:periodId/entries/generate` |
| `payroll:entry_approve` | `PATCH /payroll/entries/:id/approve` |
| `payroll:period_lock` | `PATCH /payroll/periods/:id/lock` |
| `payroll:period_unlock` | `PATCH /payroll/periods/:id/unlock` |
| `payroll:settlement_record` | `POST /payroll/entries/:id/settlements` |
| `payroll:attendance_view` | View any employee's attendance — `GET /payroll/attendance/period/:periodId`, `POST /payroll/periods/current-attendance` (find-or-create of TODAY's period only, no date/id accepted); self-scope check inside `GET /payroll/attendance/employee/:userId` (self-view needs no permission). `GET /daily-sheets/:dailySheetId/attendance` needs only sheet access (`daily_sheets:view` at the page level), like the sheet's own Crew Cash list |
| `payroll:attendance_mark` | `POST /payroll/attendance/mark` — manual per-employee-per-day marking; an `ABSENT` / `HALF_DAY` marking also posts a `LEAVE_UNPAID` `StaffLedgerEntry` in the same transaction (Amendment R16) |

### 28. Crew Cash Distribution — `crew_cash` *(NON-navigable — recorded from a card on the existing Daily Sheet detail page, no dedicated route)*
> Viewing one's OWN Crew Cash Distribution history (as the recipient `employeeId`) needs no permission at all — enforced in code (compare the requester's `userId` to the record's `employeeId`), same pattern as `payroll:view_all` above. `crew_cash:view_all` is only for seeing OTHER employees' entries, and — unlike `payroll:view_all` — **is** a flat `STAFF`/`VENDOR_ADMIN` default (see Amendment R5 above). `edit`/`delete` are additionally allowed for the entry's own creator (`createdById`) as a code-level check even without the permission, mirroring `payroll:ledger_void`'s "creator OR permission" precedent.

| Permission | Gates |
|---|---|
| `crew_cash:create` | `POST /daily-sheets/:dailySheetId/crew-cash` |
| `crew_cash:edit` | `PATCH /crew-cash/:id` (creator may also edit their own entry without this permission) |
| `crew_cash:delete` | `DELETE /crew-cash/:id` (creator may also delete their own entry without this permission) |
| `crew_cash:approve` | `PATCH /crew-cash/:id/approve` |
| `crew_cash:view_all` | View any employee's Crew Cash Distribution history (self-view needs no permission, see above) — self-scope check inside `GET /crew-cash/employee/:employeeId` |

> `GET /daily-sheets/:dailySheetId/crew-cash` (the sheet-scoped list, feeding the Daily Sheet detail card) carries no dedicated permission — `@AuthenticatedOnly()`, tenancy-scoped by `vendorId` in the service, same as the sheet's own Expense list — access to the sheet itself is already gated by `daily_sheets:view` at the page level.

### 29. Sheet Discrepancy Cases — `sheet_discrepancies` *(navigable — `/dashboard/discrepancy-cases`)*
> Cases are exclusively system-generated inside `DailySheetService.closeSheet()` / `approveClose()` (Amendment R9: the latter is the Soft Close equivalent, run when Staff/Admin approves a Driver/Salesman's self-close request rather than at direct close) — one row per non-zero bottle/empty/cash reconciliation gap, no auto-waive threshold — there is no `create`/report route, unlike `damage_cases`. `resolve` covers all three resolution outcomes (`CHARGED_TO_DRIVER` → `StaffLedgerEntry` PENALTY debit against the driver, `COMPANY_LOSS` → an `Expense` write-off row, `WAIVED` → no money moves) as one flat action, not split per-outcome.

| Permission | Gates |
|---|---|
| `sheet_discrepancies:page` | `/dashboard/discrepancy-cases` route access |
| `sheet_discrepancies:view` | `GET /sheet-discrepancy-cases`, `GET /sheet-discrepancy-cases/:id`, `GET /sheet-discrepancy-cases/:id/audit-log` |
| `sheet_discrepancies:resolve` | `PATCH /sheet-discrepancy-cases/:id/resolve` |

### 30. Van Cash Ledger — `van_cash_ledger` *(navigable — `/dashboard/cash-ledger`)*
> **Amendment R14 (Van Cash Ledger, owner-requested 2026-09-09).** New resource — a running cash balance per van, folding a driver's Daily Sheet cash handover (once office staff approves it) into a chronological feed alongside the existing Expense Center's cash-paid costs. Default holders **Admin + Manager** (added to `MANAGER_PERMISSIONS` + a `PRESET_DRIFT_BACKFILLS.manager` catch-up for existing vendors). `manage` covers setting a van's opening balance (`POST /van-cash-ledger/opening-balance`); `approve` is the office-side review of a driver's cash handover, which may also override the handed-over amount with a mandatory reason (`PATCH /van-cash-ledger/cash-in/:id/approve`). Frozen total 171 → 175; +1 page permission, +1 resource.

| Permission | Gates |
|---|---|
| `van_cash_ledger:page` | `/dashboard/cash-ledger` route access |
| `van_cash_ledger:view` | `GET /van-cash-ledger/timeline`, `GET /van-cash-ledger/stats`, `GET /van-cash-ledger/pending-handovers` |
| `van_cash_ledger:manage` | `POST /van-cash-ledger/opening-balance` |
| `van_cash_ledger:approve` | `PATCH /van-cash-ledger/cash-in/:id/approve` |
| `van_cash_ledger:remit` | `POST /van-cash-ledger/remittance`, `POST /van-cash-ledger/remittance/attachment` |
| `van_cash_ledger:remit_approve` | `PATCH /van-cash-ledger/remittance/:id/approve`, `PATCH /van-cash-ledger/remittance/:id/correct`, `PATCH /van-cash-ledger/remittance/:id/void` (PENDING rows) |
| `van_cash_ledger:remit_void` | `PATCH /van-cash-ledger/remittance/:id/void` when the remittance is already APPROVED (checked in the service) |

> **Amendment R16 (Staff Attendance & Wage Types Phase 1, owner-approved 2026-09-11).** Two new actions on the existing `payroll` resource (no new resource, no new `:page` — an attendance screen lives under `/dashboard/payroll` and inherits `payroll:page`): `attendance_view` (the vendor-wide attendance grid; self-view of one's own attendance needs no permission, code-level scope check like `payroll:view_all`) and `attendance_mark` (manual per-employee-per-day marking — an `ABSENT` / `HALF_DAY` marking also creates one `LEAVE_UNPAID` `StaffLedgerEntry` in the same transaction, via `StaffLedgerService.createTx`; the amount is an explicit caller input, no per-day divisor logic). Default holders **Admin + Manager** (added to `MANAGER_PERMISSIONS` + a `PRESET_DRIFT_BACKFILLS.manager` catch-up for existing vendors; `manager.allow` / `salesman.deny` / `driver.deny` / `viewer.deny` in the enforcement matrix). Attendance rows are auto-captured (status `PRESENT`, source `CREW_CONFIRM`) inside `DailySheetService.confirmCrew`'s transaction; attendance itself is operational data with no audit-log table of its own — the only financial consequence is the linked ledger entry, which carries its own `StaffLedgerAuditLog`. Frozen total 178 → 180; non-page total +2.
>
> **Amendment R15 (Office Cash Remittance, owner-requested 2026-09-10).** Adds the office → owner/CEO/bank cash hop as a vendor-wide `OfficeCashRemittance` (PENDING → APPROVED → counts toward the balance; a post-approval fix is a new DELTA row via `correctsEntryId`; a void is a status flip, never a DELETE). Three new actions on the existing `van_cash_ledger` resource: `remit` (record — **Accountant + Manager**), `remit_approve` (approve/reject/correct — **Manager + Admin**, deliberately NOT Accountant so a recorder cannot approve their own), `remit_void` (void an already-approved remittance — **Admin only**). `MANAGER_PERMISSIONS` + `PRESET_DRIFT_BACKFILLS` (`manager` gets `remit` + `remit_approve`; `accountant` gets `remit`). No new `:page`, no new resource. Frozen total 175 → 178; non-page total unchanged +3.

### 31. Fuel Cards — `fuel_cards` *(navigable — `/dashboard/fuel-cards`)*
> **Amendment R17 (Fuel Card Wallet, owner-requested 2026-09-15).** Fuel card top-ups (office cash → a specific `FuelCard`) were previously logged as a generic `Expense`, while the fuel actually filled into a vehicle from that card *also* generated its own `FUEL_EXPENSE` via `FuelLog` — the same rupee counted as a company cost twice. A top-up is now its own vendor-wide cash-custody tier (`FuelCardTopUp`, same family as `OfficeCashRemittance`): it reduces the Office Cash Ledger's available balance the instant it's recorded, but is never an `Expense` row — the real cost is still, and only, recognized at the `FuelLog` fill. Single-step entry (owner chose this over a second PENDING → APPROVED tier); a mistake is corrected by voiding the row (reason required, nothing deleted) and recording a fresh one. Multi-vendor, multi-card — each vendor may register any number of `FuelCard` rows. Deliberately its own resource (not folded into `fleet`) so Accountant can get `topup`/`view` without inheriting the full Fleet browse surface (`fleet:page`). Default holders: **Manager** gets the full set; **Accountant** gets `page`/`view`/`topup` only (not `manage` or `topup_void`); **Vendor Admin** via `*`. `PRESET_DRIFT_BACKFILLS` catches up existing vendors' Manager/Accountant roles. Frozen total 181 → 186; +1 page permission, +1 resource.

| Permission | Gates |
|---|---|
| `fuel_cards:page` | `/dashboard/fuel-cards` route access |
| `fuel_cards:view` | `GET /fuel-cards`, `GET /fuel-cards/:id/top-ups` |
| `fuel_cards:manage` | `POST /fuel-cards`, `PATCH /fuel-cards/:id/deactivate` |
| `fuel_cards:topup` | `POST /fuel-cards/:id/top-ups` |
| `fuel_cards:topup_void` | `PATCH /fuel-cards/top-ups/:id/void` |

### 32. Product Costs — `product_costs` *(NON-navigable — a "Cost History" entry point per product row on the existing Products page, no dedicated route)*
> **Amendment R18 (Product Cost History & COGS, owner-requested 2026-09-15).** New resource, kept separate from `products` for the same reason `pricing` was already split out — cost/margin data is more sensitive than catalog metadata (a Salesman who can view/create products in the catalog should not automatically see what the business pays the plant). `view` sees a product's cost history timeline; `manage` covers add a new cost row / edit an editable (zero-delivery) row / void the current row as one grant — no separate `create`/`update`/`delete` split, since void is a narrow, safety-railed operation that doesn't warrant its own. Also adds `analytics:view_margins` to the existing `analytics` resource (see §18) gating the COGS/Gross-Profit/Net-Profit columns in Financial analytics. Default holders **Vendor Admin (`*`) + Accountant** for all three (added to the `accountant` preset in `presets.ts` + a `PRESET_DRIFT_BACKFILLS.accountant` catch-up for existing vendors) — Manager is deliberately excluded by default, same confidentiality tier as `payroll:view_all`. No new `:page` — non-navigable, same reasoning as `crew_cash`/`van_cash_ledger`. Frozen total 186 → 189; +1 resource.

| Permission | Gates |
|---|---|
| `product_costs:view` | See a product's cost history timeline |
| `product_costs:manage` | Add a new cost row, edit an editable (zero-delivery) row, void the current row |

### 33. Charges & Credits — `customer_financial_adjustments` *(NON-navigable — a "Charges & Credits" tab on the existing customer detail page, no dedicated route)*
> **Amendment R19 (Customer Financial Adjustments, owner-approved 2026-09-21).** New resource for manual, non-delivery money events on a customer's account — service fees, penalties, discounts/credits, balance transfers, write-offs and corrections. Each is a `CustomerFinancialAdjustment` document that, once posted, produces exactly one `ADJUSTMENT` ledger `Transaction` and moves `Customer.financialBalance` in the same DB transaction (so the monthly statement stays correct); a mistake is voided by a reversal, never edited or deleted. Which action a given adjustment *kind* needs is fixed in code (`libs/shared/types/src/lib/customer-financial-adjustment.ts`), so an admin can let a role post charges without also letting it reduce what a customer owes: `create` covers charge kinds (service fee, penalty, other charge); `create_credit` covers discount / goodwill credit / other credit; `transfer` covers a balance transfer between two customers (and voiding one); `create_restricted` covers a write-off or a correction (either direction); `void` reverses any posted adjustment (voiding a transfer needs `void` **and** `transfer`). `view` reads the adjustment documents, including their staff-only internal note. Default holders **Vendor Admin (`*`) + Accountant** for all six (Accountant already holds the legacy `transactions:adjust`; added to the `accountant` preset in `presets.ts` + a `PRESET_DRIFT_BACKFILLS.accountant` catch-up for existing vendors). **Manager and every field role get none** — Manager does not hold `transactions:adjust` either. `customer_financial_adjustments:view` is added to `READ_ONLY_EXCLUDED` so Viewer's blanket `:view` grant does not leak the internal notes (same mechanism as `product_costs:view`). No new `:page` — non-navigable, same reasoning as `crew_cash`/`van_cash_ledger`/`product_costs`. Frozen total 194 → 200; +1 resource.

| Permission | Gates (endpoints ship in later phases) |
|---|---|
| `customer_financial_adjustments:view` | List / read adjustment documents |
| `customer_financial_adjustments:create` | Post a charge — service fee, penalty, other charge |
| `customer_financial_adjustments:create_credit` | Post a credit — discount, goodwill credit, other credit |
| `customer_financial_adjustments:transfer` | Move an owed balance between two customers; void a transfer (with `void`) |
| `customer_financial_adjustments:create_restricted` | Post a write-off or a correction |
| `customer_financial_adjustments:void` | Reverse a posted adjustment |

---

## B. Reference lists

### B.1 All `:page` permissions (23)
```
dashboard:page
users:page
roles:page
customers:page
orders:page
products:page
pricing:page
inventory:page
payments:page
transactions:page
daily_sheets:page
vans:page
routes:page
tracking:page
delivery_issues:page
damage_cases:page
expenses:page
analytics:page
tickets:page
notifications:page
balance_reminders:page
audit_logs:page
settings:page
```

### B.2 All action (non-page) permissions (97)
```
# dashboard (1)
dashboard:view
# users (6)
users:view  users:create  users:update  users:deactivate  users:restore  users:delete
# roles (8)
roles:view  roles:create  roles:update  roles:delete  roles:clone  roles:reset  roles:assign  roles:manage_overrides
# customers (11)
customers:view  customers:view_financial  customers:create  customers:update  customers:update_location  customers:deactivate  customers:force_deactivate  customers:force_deactivate_bottles  customers:restore  customers:delete  customers:export  customers:manage_portal
# orders (4)
orders:view  orders:approve  orders:reject  orders:dispatch
# products (4)
products:view  products:create  products:update  products:delete
# pricing (2)
pricing:view  pricing:update
# inventory (6)
inventory:view  inventory:add_stock  inventory:adjust  inventory:write_off  inventory:mark_damaged  inventory:manage_repairs
# payments (3)
payments:view  payments:approve  payments:reject
# transactions (3)
transactions:view  transactions:record_payment  transactions:adjust
# daily_sheets (11)
daily_sheets:view  daily_sheets:generate  daily_sheets:update  daily_sheets:load_out  daily_sheets:check_in  daily_sheets:close  daily_sheets:confirm_crew  daily_sheets:swap_assignment  daily_sheets:bulk_import  daily_sheets:manage_edit_locks  daily_sheets:export
# vans (7)
vans:view  vans:create  vans:update  vans:deactivate  vans:restore  vans:delete  vans:manage_crew
# routes (4)
routes:view  routes:create  routes:update  routes:delete
# tracking (2)
tracking:view  tracking:report_location
# delivery_issues (3)
delivery_issues:view  delivery_issues:plan  delivery_issues:resolve
# damage_cases (7)
damage_cases:view  damage_cases:create  damage_cases:update  damage_cases:review  damage_cases:charge  damage_cases:waive  damage_cases:reverse
# expenses (4)
expenses:view  expenses:create  expenses:update  expenses:delete
# analytics (2)
analytics:view  analytics:export
# tickets (2)
tickets:view  tickets:reply
# notifications (2)
notifications:view  notifications:configure
# balance_reminders (4)
balance_reminders:view  balance_reminders:send  balance_reminders:configure  balance_reminders:download_statements
# audit_logs (1)
audit_logs:view
# settings (2)
settings:view  settings:update
# whatsapp (2)
whatsapp:view  whatsapp:manage
# collection_policy action (1)
collection_policy:update
# conversations action (5)
conversations:create  conversations:send  conversations:acknowledge  conversations:manage_status
# payroll (12, all non-page — resource has no :page yet)
payroll:view_all  payroll:ledger_create  payroll:ledger_approve  payroll:ledger_void  payroll:ledger_reverse  payroll:ledger_correct  payroll:salary_structure_manage  payroll:period_generate  payroll:entry_approve  payroll:period_lock  payroll:period_unlock  payroll:settlement_record
```

> **Note:** the `B.2` count in its heading (97) and §E/§F totals predate the `collection_policy`/`conversations` (2026-07-16) and `payroll` (2026-08-06, Amendment R3) additions in §A above — §A is kept current on every catalog change; §E/§F have accumulated drift from earlier additions and are not repaired here (pre-existing, out of this change's scope).

---

## C. Modules considered & excluded (with reason)

| Area | Backend controller(s) | Decision |
|---|---|---|
| Vendor/tenant management, platform stats, suspend, reset-admin-password | `vendor.controller`, `dashboard.controller GET /platform` | **Excluded** — super-admin / **admin-panel** app, cross-vendor. Not part of the vendor-dashboard RBAC surface. |
| Customer self-service | `customer-portal`, `order-portal`, `payment-portal`, `ticket-portal`, `notification-portal` | **Excluded** — `CUSTOMER` role, portal app. Guarded separately. |
| Per-user self settings | `notification-preferences`, `fcm`, `users/me/change-password` | **Excluded** — acting on one's own account; no permission required. |
| Health checks | `health.controller` | **Excluded** — public/infra. |
| Payment webhook | `payment/webhook.controller POST /paymob` | **Excluded** — machine-to-machine; signature-verified, not user-gated. |
| Email | `email` module | **Excluded** — internal service, no routes. |

**No missing navigable modules found.** All 24 `/dashboard/*` route folders map to a resource (`overview`+`home`→dashboard, `warehouse`→inventory, `payment-requests`→payments, `notification-settings`→notifications, `history`→daily_sheets, `damage-report`→damage_cases). Two **new** resources are introduced by the RBAC feature itself: `roles` (management UI) and `settings` (container). `whatsapp` is the only non-navigable resource.

---

## D. Deltas from the design-doc §5 draft

The draft was illustrative; this catalog is endpoint-verified. Changes:

**Removed (no existing feature):**
- `orders`: `create, update, delete, assign, cancel, refund, print` → replaced with real `approve, reject, dispatch`.
- `products`: `import, export` (no such endpoints).
- `inventory`: `remove_stock, transfer` → replaced with real `write_off, mark_damaged, manage_repairs`.
- `payments`: `create, refund, delete` → replaced with real `approve, reject`.
- `tickets`: `close, assign` (only `reply` exists).
- `notifications`: `send` (sending is via `balance_reminders`/`whatsapp`).
- `invoices`/`statements` as a standalone resource → folded into `daily_sheets:export` + `customers:export`.
- `deliveries` as a standalone resource → folded into `daily_sheets:*` (no standalone page/endpoints).
- `users`: `export` (no endpoint).

**Added / renamed to match reality:**
- Lifecycle split `deactivate` + `restore` (from real `/deactivate` + `/reactivate` endpoints) on `users`, `customers`, `vans`.
- `customers:manage_portal`, `pricing` module, `daily_sheets:{load_out,check_in,swap_assignment,confirm_crew,bulk_import,manage_edit_locks,generate}`, `damage_cases:{review,charge,waive,reverse}`, `vans:manage_crew`, `tracking:report_location`, `roles:{clone,reset,assign,manage_overrides}`, `settings`, `whatsapp`.

> Action: update design-doc §5's table to reference this catalog, or treat this file as the authoritative override.

---

## E. Validation

- **Uniqueness:** every `resource:action` pair is unique; no two permissions collide. (23 pages + 97 actions, all distinct — verified by construction, one row per capability.)
- **Format:** all lowercase, `resource:action`, single `:` separator, `snake_case` multi-word segments (`manage_repairs`, `record_payment`, `report_location`, `manage_overrides`). No dots, no camelCase, no spaces.
- **Page coverage:** every navigable module (23) has exactly one `:page`. Every `/dashboard/*` route resolves to a `:page` (Page Registry, design-doc §5). No route left unmapped.
- **No orphan actions:** every action permission belongs to a resource that also defines a `:page` — except `whatsapp` (intentionally non-navigable). Satisfies the §6 "no action without its page" invariant.
- **Reserved word `page`** is used only as the route permission and for no other meaning.
- **Wildcard compatibility:** `resource:*` cleanly covers all listed actions incl. `:page`; `*` covers everything.

### E.1 Verification pass (2026-07-08) — 9 checks
1. ✅ Every permission maps to a real endpoint/feature (§A traceability column). One documented forward-looking capability: `settings:*` (Settings section exists; standalone page/vendor-self-profile endpoint not yet built — not added to the Page Registry until it is).
2. ✅ No duplicates/overlaps — 120 unique pairs.
3. ✅ Every frontend gate has a backend check (server-side `PermissionsGuard` is the boundary; frontend mirrors the same strings).
4. ✅ Every navigable route → exactly one `:page` (22 live routes; `settings:page` reserved).
5. ✅ Every protected vendor endpoint → ≥1 permission (full endpoint→permission map, zero gaps; portal/self/platform/infra excluded per §C).
6. ✅ No orphan permissions (every action's resource has a `:page`, except non-navigable `whatsapp`).
7. ✅ Role presets (design-doc §6) corrected to reference only valid catalog strings (removed `invoices:*`, `orders:update/cancel/create`, `inventory:remove_stock/transfer`, `deliveries:*`).
8. ✅ One source of truth — Registry, Catalog, Presets, guards, and frontend all import from `@water-supply-crm/authz`.
9. ✅ Documentation reconciled — design-doc §5 draft table replaced with a pointer to this frozen file; no conflicting permission lists remain.

---

## F. Final Summary

| Metric | Count |
|---|---|
| **Total permissions** | **123** (120 + Amendments R1, R2) |
| Page permissions (`:page`) | 23 |
| Action permissions | 100 |
| Navigable modules (page-bearing resources) | 23 |
| Non-navigable resources | 1 (`whatsapp`) |
| **Total resources** | **24** |
| New resources introduced by RBAC feature | 2 (`roles`, `settings`) |
| Excluded areas (portal/self/platform/infra) | 6 |

Largest group: `daily_sheets` (12). Smallest page-bearing: `dashboard`, `audit_logs` (2 each).

---

*Once approved, this catalog is encoded verbatim as the `PERMISSIONS` constant + `PERMISSION_GROUPS` + `PAGE_REGISTRY` in `@water-supply-crm/authz` (Phase A — Foundation).*
