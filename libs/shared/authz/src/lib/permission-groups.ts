/**
 * UI-facing view of the catalog: grouped permissions with display labels for the
 * permission-management matrix and the `GET /permissions` endpoint. Derived from
 * PERMISSION_CATALOG so it can never drift from the frozen list.
 */
import {
  PERMISSION_CATALOG,
  RESOURCES,
  type Permission,
  type Resource,
} from './permissions';

/** Display label for each action verb used across the catalog. */
export const ACTION_LABELS: Record<string, string> = {
  page: 'Page access',
  view: 'View',
  create: 'Create',
  update: 'Update',
  edit: 'Edit',
  update_location: 'Update location',
  view_financial: 'View financial summary',
  delete: 'Delete',
  deactivate: 'Deactivate',
  force_deactivate: 'Force deactivate (write off balance)',
  force_deactivate_bottles: 'Force deactivate (write off bottles)',
  restore: 'Restore',
  export: 'Export',
  clone: 'Clone',
  reset: 'Reset to preset',
  assign: 'Assign',
  manage_overrides: 'Manage overrides',
  manage_portal: 'Manage portal account',
  bottle_wallet_adjust: 'Adjust bottle wallet (inventory correction)',
  approve: 'Approve',
  reject: 'Reject',
  dispatch: 'Dispatch',
  add_stock: 'Add stock',
  adjust: 'Adjust',
  write_off: 'Write off',
  mark_damaged: 'Mark damaged / leaked',
  manage_repairs: 'Manage repairs',
  record_payment: 'Record payment',
  edit_payment: 'Edit payment',
  delete_payment: 'Delete payment',
  generate: 'Generate',
  load_out: 'Load out',
  check_in: 'Check in',
  close: 'Close',
  request_close: 'Request close (self-close)',
  approve_close: 'Approve close request',
  reject_close: 'Reject close request',
  confirm_crew: 'Confirm crew',
  swap_assignment: 'Swap assignment',
  bulk_import: 'Bulk import',
  manage_edit_locks: 'Manage edit locks',
  correct: 'Add correction',
  move_customer: 'Move customer to another van/sheet',
  void_delivery: 'Void delivery',
  edit_closed_trip: 'Edit closed-sheet trip',
  record_walk_in: 'Record walk-in / self-pickup delivery',
  edit_closed_expense: 'Edit closed-sheet expense',
  reprice: 'Bulk reprice closed deliveries',
  // Cancel & redo an open sheet. ("reset" is already the roles/users verb
  // "Reset to preset", so the daily sheet action is reset_sheet.)
  reset_sheet: 'Reset sheet (all stops back to pending)',
  reopen_trip: 'Reopen a checked-in trip',
  delete_trip: 'Delete a trip',
  manage_crew: 'Manage default crew',
  report_location: 'Report location',
  plan: 'Plan',
  resolve: 'Resolve',
  review: 'Review',
  charge: 'Charge',
  waive: 'Waive',
  reverse: 'Reverse',
  reply: 'Reply',
  configure: 'Configure',
  send: 'Send',
  manage: 'Manage',
  view_all: 'View all employees',
  ledger_create: 'Log ledger entry',
  ledger_approve: 'Approve ledger entry',
  ledger_void: 'Void ledger entry',
  ledger_reverse: 'Reverse ledger entry',
  ledger_correct: 'Correct ledger entry',
  salary_structure_manage: 'Manage salary structures',
  period_generate: 'Generate payroll draft',
  entry_approve: 'Approve payroll entry',
  period_lock: 'Lock payroll period',
  period_unlock: 'Unlock payroll period',
  settlement_record: 'Record settlement',
  attendance_view: 'View attendance',
  attendance_mark: 'Mark attendance',
  advance_plan_manage: 'Manage advance plans (installments)',
  config_manage: 'Manage payroll cutoff/cash-window settings',
  slip_send: 'Send salary slips on WhatsApp',
  download_statements: 'Download customer statement PDFs (ZIP)',
  remit: 'Record office cash handover to owner',
  remit_approve: 'Approve office cash handover',
  remit_void: 'Void an approved office cash handover',
  close_period: 'Close / reopen a cash ledger period',
  override_lock: 'Write into a closed cash ledger period',
  approve_shortfall: 'Release / approve a short-approved cash handover',
  // `export` reuses the shared 'Export' label above (financial data export for van_cash_ledger).
  topup: 'Record fuel card top-up',
  topup_void: 'Void a fuel card top-up',
  view_margins: 'View cost / margin figures',
  // Customer Financial Adjustments (Amendment R19). `create` reuses the shared 'Create'
  // label above (post a charge); the group header is "Charges & Credits".
  create_credit: 'Post credit / discount',
  transfer: 'Transfer balance between customers',
  create_restricted: 'Post write-off / correction',
  void: 'Void',
  // Customer Flags (Amendment R23).
  manage_categories: 'Manage flag categories',
  apply: 'Apply / resolve customer flag',
  // Fleet Alert Recipients (Amendment R24).
  manage_alerts: 'Manage WhatsApp alert recipients',
  // Customer Deposits (Amendment R25). `view`/`write_off`/`void` reuse the
  // shared labels above.
  collect: 'Collect deposit',
  refund: 'Refund deposit',
  manage_config: 'Enable / disable deposits for this vendor',
  // Vendor Data Import. `view` reuses the shared label above.
  upload: 'Upload & map import files',
  execute: 'Run (confirm) an import',
  revert: 'Revert an import',
};

/** A single permission with display metadata for the role editor. */
export interface PermissionMeta {
  /** The permission string, e.g. `customers:update`. */
  key: Permission;
  /** The action verb, e.g. `update`. */
  action: string;
  /** Display label, e.g. `Update`. */
  label: string;
  /** True for the reserved `:page` route permission. */
  isPage: boolean;
}

/** A resource group (accordion section in the permission-management UI). */
export interface PermissionGroup {
  resource: Resource;
  label: string;
  /** True when the resource has a page/route (owns a `:page` permission). */
  navigable: boolean;
  permissions: PermissionMeta[];
}

/** Human-readable label for an action verb (falls back to the raw verb). */
export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action;
}

/** Grouped catalog for the UI — one group per resource, in catalog order. */
export const PERMISSION_GROUPS: readonly PermissionGroup[] = RESOURCES.map((resource) => {
  const def = PERMISSION_CATALOG[resource];
  return {
    resource,
    label: def.label,
    navigable: def.navigable,
    permissions: def.actions.map((action) => ({
      key: `${resource}:${action}` as Permission,
      action,
      label: actionLabel(action),
      isPage: action === 'page',
    })),
  };
});
