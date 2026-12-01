/**
 * Authorization enforcement matrix — the policy-level regression suite.
 *
 * For each system role it resolves the effective permission set (preset → resolver) and
 * asserts a representative allow/deny matrix. This is the deterministic guard against
 * future authorization drift. (HTTP/guard-level enforcement is covered by the backend
 * permissions.guard spec; role identity markers — platform/portal/public/authenticated —
 * are covered there too. CUSTOMER holds no vendor permissions and is asserted here.)
 */
import { resolveEffectivePermissions } from './resolver';
import { hasPermission } from './patterns';
import { getPresetPermissions, type RoleKey } from './presets';
import type { Permission } from './permissions';

function can(role: RoleKey) {
  const eff = new Set(resolveEffectivePermissions({ rolePermissions: getPresetPermissions(role) }));
  return (p: Permission) => hasPermission(eff, p);
}

interface Row {
  allow: Permission[];
  deny: Permission[];
}

const MATRIX: Record<RoleKey, Row> = {
  super_admin: {
    allow: ['users:delete', 'roles:update', 'payments:approve', 'daily_sheets:correct', 'daily_sheets:reprice', 'settings:update', 'whatsapp:manage', 'payroll:period_lock'],
    deny: [],
  },
  vendor_admin: {
    allow: ['daily_sheets:delete', 'daily_sheets:reset_sheet', 'daily_sheets:reopen_trip', 'daily_sheets:delete_trip', 'users:delete', 'roles:update', 'payments:approve', 'daily_sheets:correct', 'daily_sheets:reprice', 'settings:update', 'whatsapp:manage', 'company_profile:page', 'company_profile:view', 'company_profile:update', 'whatsapp:page', 'inventory:write_off', 'payroll:period_lock', 'payroll:view_all', 'payroll:attendance_view', 'payroll:attendance_mark', 'payroll:config_manage', 'payroll:slip_send', 'balance_reminders:download_statements', 'crew_cash:approve', 'crew_cash:view_all', 'customers:deactivate', 'customers:force_deactivate', 'customers:force_deactivate_bottles', 'customers:bottle_wallet_adjust', 'customer_financial_adjustments:create_restricted', 'customer_financial_adjustments:transfer', 'customer_financial_adjustments:void', 'customer_deposits:refund', 'customer_deposits:write_off', 'customer_deposits:void', 'customer_deposits:manage_config', 'data_imports:view', 'data_imports:upload', 'data_imports:execute', 'data_imports:revert'],
    deny: [],
  },
  manager: {
    allow: [
      'dashboard:view', 'customers:view', 'customers:view_financial', 'customers:update', 'customers:update_location',
      'customers:export', 'pricing:update', 'orders:approve', 'daily_sheets:update', 'daily_sheets:confirm_crew',
      'daily_sheets:manage_edit_locks', 'daily_sheets:export', 'daily_sheets:move_customer', 'daily_sheets:void_delivery',
      'daily_sheets:edit_closed_trip', 'daily_sheets:record_walk_in', 'daily_sheets:edit_closed_expense',
      'inventory:add_stock', 'damage_cases:review',
      'tracking:view', 'analytics:export', 'payroll:ledger_create',
      'payroll:salary_structure_manage', 'payroll:period_generate', 'payroll:settlement_record',
      // Staff Attendance & Wage Types Phase 1 (Amendment R16) — Manager records
      // and reviews attendance, flat default alongside the four payroll actions above.
      'payroll:attendance_view', 'payroll:attendance_mark',
      // Advance Installments (Amendment R21) — flat default alongside the four
      // payroll actions above.
      'payroll:advance_plan_manage',
      // crew_cash:view_all IS a flat STAFF default here — unlike payroll:view_all
      // below, this resource's §11 table has no distinctly-worded override-only
      // phrasing for view_all (Amendment R5).
      'crew_cash:create', 'crew_cash:edit', 'crew_cash:delete', 'crew_cash:approve', 'crew_cash:view_all',
      // Customer Deposits (Amendment R25): Manager may view + collect, not refund/write_off/void.
      'customer_deposits:view', 'customer_deposits:collect',
      // Vendor Data Import: Manager may upload/map/preview, not execute/revert.
      'data_imports:view', 'data_imports:upload',
    ],
    deny: [
      'data_imports:execute', 'data_imports:revert',
      'users:create', 'users:delete', 'customers:delete', 'payments:approve', 'transactions:adjust',
      'damage_cases:charge', 'daily_sheets:correct', 'inventory:write_off', 'inventory:adjust',
      'roles:view', 'roles:update', 'settings:update', 'audit_logs:view', 'balance_reminders:send', 'whatsapp:manage', 'whatsapp:page', 'company_profile:page', 'company_profile:view', 'company_profile:update',
      'payroll:ledger_approve', 'payroll:ledger_void', 'payroll:ledger_reverse', 'payroll:ledger_correct',
      'payroll:entry_approve', 'payroll:period_lock', 'payroll:period_unlock',
      // view_all is override-only (Amendment R3) — MANAGER does not get it by default,
      // unlike ledger_create/salary_structure_manage/period_generate above.
      'payroll:view_all',
      // config_manage (Amendment R22, Dual-Cutoff Payroll Flexibility) is
      // VENDOR_ADMIN-only by default, same tier as period_unlock/view_all above.
      'payroll:config_manage',
      // slip_send (salary-slip WhatsApp) is VENDOR_ADMIN-only by default, same tier.
      'payroll:slip_send',
      // download_statements (statement PDF/ZIP download) is VENDOR_ADMIN-only by default.
      'balance_reminders:download_statements',
      // Customer Deposits manage_config (Amendment R25) is VENDOR_ADMIN-only by
      // default, same tier as payroll:config_manage above.
      'customer_deposits:manage_config',
      // Customer Force Deactivate (owner-requested 2026-09-09) is VENDOR_ADMIN-only
      // by default — Manager can be granted it explicitly but does not hold it.
      'customers:force_deactivate',
      'customers:force_deactivate_bottles',
      // Bottle Wallet Adjustment (owner-requested 2026-09-15) is ADMIN-only by
      // default — Manager can be granted it explicitly but does not hold it.
      'customers:bottle_wallet_adjust',
      // Bulk Closed Delivery Repricing (owner-requested 2026-09-15) is ADMIN-only
      // by default, same as daily_sheets:correct above — Manager can be granted
      // it explicitly but does not hold it.
      'daily_sheets:reprice',
      // Cancel & redo an open sheet — destructive, ADMIN-only by default.
      'daily_sheets:delete', 'daily_sheets:reset_sheet', 'daily_sheets:reopen_trip', 'daily_sheets:delete_trip',
      // Customer Financial Adjustments (Amendment R19): Manager holds NONE of the six —
      // it does not hold `transactions:adjust` either (denied above), so this keeps
      // parity. Reducing what a customer owes is Vendor Admin + Accountant only.
      'customer_financial_adjustments:view', 'customer_financial_adjustments:create',
      'customer_financial_adjustments:create_credit', 'customer_financial_adjustments:transfer',
      'customer_financial_adjustments:create_restricted', 'customer_financial_adjustments:void',
    ],
  },
  accountant: {
    allow: [
      'dashboard:view', 'payments:approve', 'payments:reject', 'transactions:record_payment', 'transactions:adjust',
      'analytics:view', 'analytics:export', 'balance_reminders:send', 'customers:view', 'customers:view_financial', 'customers:export',
      // Customer Financial Adjustments (Amendment R19): Accountant holds the full set.
      'customer_financial_adjustments:view', 'customer_financial_adjustments:create',
      'customer_financial_adjustments:create_credit', 'customer_financial_adjustments:transfer',
      'customer_financial_adjustments:create_restricted', 'customer_financial_adjustments:void',
      // Customer Deposits (Amendment R25): Accountant holds the full set.
      'customer_deposits:view', 'customer_deposits:collect', 'customer_deposits:refund',
      'customer_deposits:write_off', 'customer_deposits:void',
      'data_imports:view',
    ],
    deny: ['whatsapp:page', 'company_profile:update', 'company_profile:view', 'data_imports:upload', 'data_imports:execute', 'data_imports:revert', 'customers:update', 'customers:delete', 'orders:approve', 'daily_sheets:update', 'users:create', 'roles:update', 'inventory:add_stock', 'payroll:view_all', 'crew_cash:create', 'crew_cash:view_all'],
  },
  support: {
    allow: ['dashboard:view', 'tickets:reply', 'orders:reject', 'customers:view', 'customers:update', 'delivery_issues:resolve'],
    deny: ['orders:approve', 'customers:view_financial', 'customers:delete', 'payments:approve', 'daily_sheets:update', 'roles:update', 'payroll:view_all', 'crew_cash:create', 'crew_cash:view_all'],
  },
  salesman: {
    allow: ['dashboard:view', 'customers:view', 'customers:create', 'customers:update', 'customers:update_location', 'customers:deactivate', 'customers:restore', 'orders:view', 'daily_sheets:update', 'products:view', 'crew_cash:create'],
    deny: ['customers:view_financial', 'customers:force_deactivate', 'customers:force_deactivate_bottles', 'customers:bottle_wallet_adjust', 'customers:delete', 'orders:approve', 'payments:approve', 'daily_sheets:confirm_crew', 'inventory:add_stock', 'roles:update', 'payroll:view_all', 'payroll:attendance_mark', 'crew_cash:approve', 'crew_cash:view_all', 'daily_sheets:move_customer', 'daily_sheets:void_delivery', 'daily_sheets:edit_closed_trip', 'daily_sheets:record_walk_in', 'daily_sheets:edit_closed_expense', 'customer_financial_adjustments:view', 'customer_financial_adjustments:create'],
  },
  loader: {
    allow: ['dashboard:view', 'inventory:view', 'inventory:add_stock', 'daily_sheets:load_out', 'daily_sheets:check_in', 'vans:view'],
    deny: ['inventory:adjust', 'inventory:write_off', 'daily_sheets:update', 'daily_sheets:generate', 'customers:create', 'payments:approve', 'payroll:view_all', 'crew_cash:create'],
  },
  driver: {
    allow: [
      'dashboard:page', 'customers:view', 'customers:create', 'customers:update_location', 'daily_sheets:update',
      'daily_sheets:load_out', 'daily_sheets:check_in', 'damage_cases:create', 'expenses:create', 'tracking:report_location',
      'crew_cash:create',
    ],
    deny: [
      'dashboard:view', 'customers:update', 'customers:view_financial', 'customers:delete', 'daily_sheets:confirm_crew',
      'daily_sheets:manage_edit_locks', 'daily_sheets:export', 'daily_sheets:correct', 'daily_sheets:reprice', 'tracking:view', 'expenses:view',
      'payments:approve', 'damage_cases:review', 'roles:view', 'payroll:view_all', 'payroll:ledger_create',
      'payroll:attendance_mark', 'payroll:period_lock', 'crew_cash:approve', 'crew_cash:view_all', 'daily_sheets:move_customer', 'daily_sheets:void_delivery',
      'daily_sheets:edit_closed_trip', 'daily_sheets:record_walk_in', 'daily_sheets:edit_closed_expense',
      // Drivers hold customers:view, so this is the guard that keeps them out of the
      // adjustment documents (Amendment R19).
      'customer_financial_adjustments:view', 'customer_financial_adjustments:create',
      // Customer Deposits (Amendment R25): a driver's in-delivery deposit
      // collection rides on daily_sheets:update (SubmitDeliveryDto), not this
      // resource — driver holds none of it directly.
      'customer_deposits:view', 'customer_deposits:collect',
    ],
  },
  viewer: {
    allow: ['dashboard:view', 'customers:view', 'orders:view', 'analytics:view', 'audit_logs:view', 'roles:view', 'tracking:view', 'inventory:view', 'customer_deposits:view'],
    deny: [
      'customers:view_financial', 'customers:create', 'customers:update', 'customers:delete', 'customers:export',
      'orders:approve', 'roles:update', 'payments:approve', 'daily_sheets:update', 'inventory:add_stock', 'users:create',
      'payroll:view_all', 'payroll:attendance_mark', 'crew_cash:create', 'crew_cash:view_all',
      // Product Cost History & COGS (2026-09-15 polish): READ_ONLY_EXCLUDED in
      // presets.ts keeps this out of Viewer's blanket read-only grant despite its
      // action literally being `view` — regression test for that exclusion.
      'product_costs:view',
      // Customer Financial Adjustments (Amendment R19): same READ_ONLY_EXCLUDED mechanism —
      // documents carry a staff-only internal note, so Viewer's blanket `:view` must not
      // include them.
      'customer_financial_adjustments:view',
      // Vendor Data Import: raw customer PII — excluded from the blanket read-only grant.
      'data_imports:view', 'data_imports:page', 'company_profile:view', 'company_profile:page', 'whatsapp:page',
    ],
  },
};

describe('enforcement matrix (role → permission)', () => {
  for (const role of Object.keys(MATRIX) as RoleKey[]) {
    describe(role, () => {
      const check = can(role);
      for (const p of MATRIX[role].allow) {
        it(`ALLOWS ${p}`, () => expect(check(p)).toBe(true));
      }
      for (const p of MATRIX[role].deny) {
        it(`DENIES ${p}`, () => expect(check(p)).toBe(false));
      }
    });
  }

  it('CUSTOMER identity holds no vendor permissions (portal is marker-gated)', () => {
    // Customers have roleId=null → resolver yields an empty vendor-permission set.
    const eff = resolveEffectivePermissions({ rolePermissions: [] });
    expect(eff).toEqual([]);
  });
});
