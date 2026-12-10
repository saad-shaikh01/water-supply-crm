# Van Breakdown / Reassign Remaining

When a van cannot finish its route (breakdown, driver unavailable, overload...), staff hand the
still-open stops to one or more other vans in a single all-or-nothing action, with a mandatory reason.

## Design
- Reuses the in-place move of `DailySheetItem` (see `customer-swap-move-progress.md`): no copy/cancel, so
  analytics never counts a moved stop as missed; conversations follow the item.
- Shared core: `DailySheetService.moveItemsToDestinationTx` (used by `moveDeliveryItems` AND `reassignRemaining`).
- Eligible statuses: PENDING / NOT_AVAILABLE / RESCHEDULED. Delivered stops stay on the source sheet.
- Permission: existing `daily_sheets:move_customer` (no new permission).

## Schema (additive, migration `20261211000000_add_move_reason_to_delivery_move_log`, NOT applied)
`DeliveryItemMoveLog`: `reason MoveReason?`, `note String?`, `batchId String?` + indexes. Enum `MoveReason`.
Note: `note` on the old `items/move` DTO used to be silently dropped; it is now persisted.

## API
- `GET  /daily-sheets/:id/reassign-preview?date=` movable stops (route order) + van options with stop load
- `POST /daily-sheets/:id/reassign-remaining` `{ destinationDate, reason, note?, groups:[{destinationVanId,itemIds[]}] }`
  - one group = all to one van; several = split. Rejects: closed/walk-in source, past date, source van on same
    date, van listed twice, item in two groups, item not on this sheet, cross-vendor, non-movable status,
    closed destination, duplicate customer+product on destination.
- `GET  /daily-sheets/reassign-report?dateFrom&dateTo` counts by reason and source van.
- `PATCH /daily-sheets/items/move` accepts optional `reason`.

## UI
Sheet detail banner "Reassign remaining" -> `ReassignRemainingDialog` (all-to-one / split: per-row van, tick + apply,
split-evenly in route order). Reason shown on Moved Out rows and the MOVED IN badge. Page header "Reassign Report".

## Out of scope
Stock transfer between vans (Van 1 check-in returns stock; destination van is loaded separately), customer
WhatsApp notification, geo-nearest suggestions, commission/payroll credit changes.

## Verification
`daily-sheet-move.spec.ts` (12, unchanged, pass) + `daily-sheet-reassign.spec.ts` (15 new, mock-based).
Real-Postgres rollback of a failed multi-group transaction relies on `$transaction` and is NOT covered by the mocks.
