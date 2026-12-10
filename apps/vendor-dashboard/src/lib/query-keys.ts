export const queryKeys = {
  auth: {
    me: ['auth', 'me'] as const,
  },
  dashboard: {
    overview: ['dashboard', 'overview'] as const,
    daily: (date: string) => ['dashboard', 'daily', date] as const,
  },
  customers: {
    all: (params: object) => ['customers', params] as const,
    stats: (params: object) => ['customers', 'stats', params] as const,
    one: (id: string) => ['customers', id] as const,
  },
  // Customer Flags (owner-requested 2026-09-29).
  customerFlags: {
    categories: () => ['customer-flag-categories'] as const,
    history: (customerId: string) => ['customers', customerId, 'flags'] as const,
  },
  products: {
    all: (params?: object) => ['products', ...(params ? [params] : [])],
    one: (id: string) => ['products', id] as const,
  },
  // Historical Product Cost & COGS (docs/features/product-cost-history-and-cogs.md).
  productCosts: {
    history: (productId: string, kind: 'BOTTLE' | 'CAP' = 'BOTTLE') => ['product-costs', 'history', productId, kind] as const,
  },
  routes: {
    all: (params?: object) => ['routes', ...(params ? [params] : [])],
    one: (id: string) => ['routes', id] as const,
  },
  vans: {
    all: (params?: object) => ['vans', ...(params ? [params] : [])],
    one: (id: string) => ['vans', id] as const,
  },
  users: {
    all: (params?: object) => ['users', ...(params ? [params] : [])],
    access: (id: string) => ['users', id, 'access'] as const,
  },
  roles: {
    all: () => ['roles'] as const,
    one: (id: string) => ['roles', id] as const,
  },
  permissions: {
    catalog: () => ['permissions', 'catalog'] as const,
  },
  sheets: {
    all: (params: object) => ['sheets', params] as const,
    one: (id: string) => ['sheets', id] as const,
  },
  transactions: {
    all: (params: object) => ['transactions', params] as const,
  },
  warehouse: {
    stock: (vendorId?: string) => ['warehouse', 'stock', ...(vendorId ? [vendorId] : [])] as const,
    universe: () => ['warehouse', 'universe'] as const,
    transactions: (params: object) => ['warehouse', 'transactions', params] as const,
    repairs: (params: object) => ['warehouse', 'repairs', params] as const,
    summary: (params: object) => ['warehouse', 'summary', params] as const,
  },
  // Crew Cash Distribution (docs/features/crew-operational-cash-distribution.md).
  crewCash: {
    forSheet: (sheetId: string) => ['crew-cash', 'for-sheet', sheetId] as const,
    dailyLimit: (params: object) => ['crew-cash', 'daily-limit', params] as const,
    dailyLimitAll: () => ['crew-cash', 'daily-limit'] as const,
  },
  // Customer Communication Center (docs/features/customer-communication-center.md).
  communication: {
    forItem: (itemId: string) => ['conversation', 'for-item', itemId] as const,
    forCustomer: (customerId: string) => ['conversation', 'for-customer', customerId] as const,
    messages: (conversationId: string) => ['conversation-messages', conversationId] as const,
    inbox: (params: object) => ['conversations', params] as const,
  },
  // Payroll (docs/features/staff-payroll-financial-management.md).
  payroll: {
    eligibleEmployees: () => ['payroll', 'eligible-employees'] as const,
    openPeriod: () => ['payroll', 'open-period'] as const,
    currentAttendancePeriod: () => ['payroll', 'current-attendance-period'] as const,
    periodEntries: (periodId: string) => ['payroll', 'period-entries', periodId] as const,
    pendingLedgerCount: () => ['payroll', 'pending-ledger-count'] as const,
    salaryHistory: (userId: string) => ['payroll', 'salary-history', userId] as const,
    effectiveSalary: (userId: string) => ['payroll', 'effective-salary', userId] as const,
    unsettledLedger: (userId: string) => ['payroll', 'unsettled-ledger', userId] as const,
    ledgerTimeline: (userId: string, params: object) => ['payroll', 'ledger-timeline', userId, params] as const,
    entryBreakdown: (entryId: string) => ['payroll', 'entry-breakdown', entryId] as const,
    periods: () => ['payroll', 'periods'] as const,
    entrySettlements: (entryId: string) => ['payroll', 'entry-settlements', entryId] as const,
    attendanceByPeriod: (periodId: string) => ['payroll', 'attendance-period', periodId] as const,
    attendanceByEmployee: (userId: string) => ['payroll', 'attendance-employee', userId] as const,
    attendanceCategories: () => ['payroll', 'attendance-categories'] as const,
    attendanceSearch: (params: object) => ['payroll', 'attendance-search', params] as const,
    advancePlansByEmployee: (userId: string) => ['payroll', 'advance-plans-employee', userId] as const,
    advanceVendorSummary: () => ['payroll', 'advance-vendor-summary'] as const,
    advancePendingCount: (periodId: string) => ['payroll', 'advance-pending-count', periodId] as const,
    vendorConfig: () => ['payroll', 'vendor-config'] as const,
    slipStatus: (periodId: string) => ['payroll', 'slip-status', periodId] as const,
    slipPreview: (periodId: string, key: string) => ['payroll', 'slip-preview', periodId, key] as const,
    slipDispatch: (dispatchId: string) => ['payroll', 'slip-dispatch', dispatchId] as const,
  },
  // Fleet Operations & Vehicle Intelligence (docs/features/fleet-operations-vehicle-intelligence.md).
  fleet: {
    // §17 Amendment (2026-08-21) — keyed by vehicleId (the physical vehicle),
    // not vanId (the route/slot) — see docs/features/fleet-operations-vehicle-intelligence.md §17.
    vehicles: (params?: object) => ['fleet', 'vehicles', ...(params ? [params] : [])],
    vehicle: (vehicleId: string) => ['fleet', 'vehicles', vehicleId] as const,
    overview: () => ['fleet', 'overview'] as const,
    costSummary: (vehicleId: string) => ['fleet', 'cost-summary', vehicleId] as const,
    periodSummary: (vehicleId: string, params?: object) => ['fleet', 'period-summary', vehicleId, ...(params ? [params] : [])],
    monthlyReport: (vehicleId: string, params?: object) => ['fleet', 'monthly-report', vehicleId, ...(params ? [params] : [])],
    otherExpenses: (vehicleId: string, params?: object) => ['fleet', 'other-expenses', vehicleId, ...(params ? [params] : [])],
    dailyChecks: (dailySheetId: string) => ['fleet', 'daily-checks', dailySheetId] as const,
    checkHistory: (vehicleId: string, params?: object) =>
      ['fleet', 'daily-checks', 'history', vehicleId, ...(params ? [params] : [])],
    fuelLogs: (params?: object) => ['fleet', 'fuel-logs', ...(params ? [params] : [])],
    fuelLog: (id: string) => ['fleet', 'fuel-logs', id] as const,
    maintenanceStatus: (vehicleId: string) => ['fleet', 'maintenance-status', vehicleId] as const,
    maintenanceFleetStatus: () => ['fleet', 'maintenance-status'] as const,
    serviceRecords: (params?: object) => ['fleet', 'service-records', ...(params ? [params] : [])],
    serviceRecord: (id: string) => ['fleet', 'service-records', id] as const,
    serviceTypes: () => ['fleet', 'service-types'] as const,
    // Fleet Alert Recipients (owner-requested 2026-09-29) — vendor-wide, not per-vehicle.
    alertRecipients: () => ['fleet', 'alert-recipients'] as const,
  },
};
