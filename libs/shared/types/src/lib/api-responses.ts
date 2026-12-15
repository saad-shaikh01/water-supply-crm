export type DeliveryStatusType =
  | 'PENDING'
  | 'COMPLETED'
  | 'EMPTY_ONLY'
  | 'NOT_AVAILABLE'
  | 'RESCHEDULED'
  | 'CANCELLED'
  | 'VOIDED';

/** Void Delivery — structured reason on a void (mirrors the Prisma enum). */
export type DeliveryVoidReason =
  | 'DUPLICATE'
  | 'WRONG_SHEET'
  | 'WRONG_DATE'
  | 'NEVER_HAPPENED'
  | 'DATA_ENTRY_ERROR'
  | 'OTHER';

export type PaymentTypeValue = 'MONTHLY' | 'CASH';

export interface PaginatedResponse<T> {
  data: T[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface ProductSummary {
  id: string;
  name: string;
  basePrice: number;
}

export interface BottleWallet {
  id: string;
  balance: number;
  productId: string;
  product: Pick<ProductSummary, 'id' | 'name'>;
}

export type BottleWalletAdjustmentMode = 'DELTA' | 'SET';

export interface BottleWalletAdjustmentResult {
  customerId: string;
  productId: string;
  productName: string;
  oldBalance: number;
  newBalance: number;
  mode: BottleWalletAdjustmentMode;
  reason: string;
}

export interface CustomPrice {
  id: string;
  customPrice: number;
  productId: string;
  product: Pick<ProductSummary, 'id' | 'name' | 'basePrice'>;
}

export interface DeliverySchedule {
  id: string;
  dayOfWeek: number;
  vanId: string;
  routeSequence: number | null;
  van: { id: string; plateNumber: string };
}

// Customer Flags (owner-requested 2026-09-29) — see CustomerFlagCategory/
// CustomerFlag models. `category` is included on every flag row the API
// returns; `activeFlagCount` is only present on CustomerFlagCategory list
// rows (the manage-categories dialog), not on flags embedded elsewhere.
export interface CustomerFlagCategory {
  id: string;
  name: string;
  color: string;
  defaultMessage: string | null;
  isActive: boolean;
  activeFlagCount?: number;
}

export interface CustomerFlag {
  id: string;
  message: string;
  status: 'OPEN' | 'RESOLVED';
  category: CustomerFlagCategory;
  createdByName: string;
  createdAt: string;
  resolvedByName?: string | null;
  resolvedAt?: string | null;
  resolvedReason?: string | null;
}

export interface CustomerDetail {
  id: string;
  name: string;
  customerCode: string;
  phoneNumber: string;
  address: string;
  floor: string | null;
  nearbyLandmark: string | null;
  deliveryInstructions: string | null;
  latitude: number | null;
  longitude: number | null;
  googleMapsUrl: string | null;
  financialBalance: number;
  paymentType: PaymentTypeValue;
  isBillingExempt: boolean;
  deductsIncomeTax?: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  routeId: string | null;
  route: { id: string; name: string } | null;
  group?: { id: string; name: string } | null;
  subGroup?: { id: string; name: string } | null;
  wallets: BottleWallet[];
  customPrices: CustomPrice[];
  deliverySchedules: DeliverySchedule[];
  user: { id: string; email: string } | null;
  flags: CustomerFlag[];
}

export interface ConsumptionPeriod {
  from: string; // YYYY-MM-DD
  to: string;   // YYYY-MM-DD
  days: number; // elapsed days used for per-day rates
  allTime: boolean;
}

export interface ConsumptionSummary {
  deliveryCount: number;
  totalFilledDropped: number;
  totalEmptyReceived: number;
  avgFilledPerDelivery: number;
  bottlesPerDay: number;
  avgDaysBetweenDeliveries: number | null;
}

export interface ConsumptionTrend {
  prevFrom: string;
  prevTo: string;
  prevBottlesPerDay: number;
  changePct: number | null;
}

export type ConsumptionRateStatus = 'ON_TARGET' | 'ATTENTION' | 'ACTION';

export interface ConsumptionByProduct {
  product: Pick<ProductSummary, 'id' | 'name'>;
  currentWalletBalance: number;
  periodEndWalletBalance: number;
  deliveryCount: number;
  totalConsumed: number;
  totalEmptyReceived: number;
  avgPerDelivery: number;
  bottlesPerDay: number;
  estStockDaysLeft: number | null;
  consumptionRate: string; // e.g. "82.5%" or "N/A"
  rateStatus: ConsumptionRateStatus | null;
}

export interface CustomerConsumption {
  customerId: string;
  customerName: string;
  period: ConsumptionPeriod;
  summary: ConsumptionSummary;
  byProduct: ConsumptionByProduct[];
  trend: ConsumptionTrend | null;
}

export interface CustomerScheduleItem {
  id: string;
  date: string | null;
  status: DeliveryStatusType;
  filledDropped: number;
  product: Pick<ProductSummary, 'name'> | null;
  dailySheet: { date: string } | null;
}

export interface CustomerWalletSummary {
  balance: number;
  productId: string;
  product: { name: string };
}

// Customer Communication Center (docs/features/customer-communication-center.md).
// ConversationMessage evolved from the old DeliveryItemNote table (Phase 1);
// the DeliveryItemNote alias itself was removed in Phase 7.
// Per-message delivery context — which delivery this specific message is
// about (Conversation is per-customer; a running thread can span many days).
export interface ConversationMessageItem {
  id: string;
  sequence: number;
  dailySheetId: string;
  dailySheet: { id: string; date: string; van: { plateNumber: string } };
}

export interface ConversationMessage {
  id: string;
  type: 'TEXT' | 'VOICE';
  text: string | null;
  audioKey: string | null;
  audioDuration: number | null;
  /** 0-100 peak bars; null/absent on voice messages sent before this existed. */
  audioWaveform?: number[] | null;
  /** First listen by someone other than the sender. */
  playedAt?: string | null;
  requiresAck: boolean;
  acknowledgedAt: string | null;
  acknowledgedById: string | null;
  createdAt: string;
  createdBy: { id: string; name: string };
  item: ConversationMessageItem;
}

export interface ConversationContext {
  id: string;
  status: 'OPEN' | 'RESOLVED' | 'CLOSED';
  waitingOn: 'DRIVER' | 'OFFICE' | null;
  messageCount: number;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  customer: {
    id: string;
    name: string;
    customerCode: string;
    phoneNumber: string | null;
    // Customer Flags (owner-requested 2026-09-29) — OPEN flags only.
    flags?: { id: string; message: string; category: { id: string; name: string; color: string } }[];
  };
  // Nullable: a freshly-created, unmessaged conversation (get-or-create with
  // zero sends) has none of this yet — it's the "most recently discussed
  // delivery" rollup, written only when a real message is sent.
  dailySheet: { id: string; date: string; isClosed: boolean } | null;
  van: { id: string; plateNumber: string } | null;
  salesman: { id: string; name: string } | null;
  item: { id: string; sequence: number; status: DeliveryStatusType; product: { id: string; name: string } } | null;
}

export interface DeliveryItem {
  id: string;
  sequence: number;
  customerId: string;
  customer?: {
    name: string;
    address: string;
    customerCode: string;
    floor?: string | null;
    nearbyLandmark?: string | null;
    deliveryInstructions?: string | null;
    latitude?: number | null;
    longitude?: number | null;
    phoneNumber?: string | null;
    paymentType?: PaymentTypeValue;
    isBillingExempt?: boolean;
    /** Customer withholds income tax — shows the "tax deducted" field when recording. */
    deductsIncomeTax?: boolean;
    financialBalance?: number;
    previousMonthOutstanding?: number;
    /** Avg bottles dropped per delivery ÷ current bottle-wallet balance (×100,
     *  capped at 100) — how much of the stock the customer holds actually
     *  cycles each visit. Low = bottles piling up / locked at the customer.
     *  Averaged over the last few deliveries (`consumptionSampleSize`); null
     *  when there is no delivery to sample or the wallet balance is 0. */
    consumptionRate?: number | null;
    /** Number of recent deliveries that fed `consumptionRate` (0 = none). */
    consumptionSampleSize?: number;
    wallets?: CustomerWalletSummary[];
    customPrices?: { productId: string; customPrice: number }[];
    // Customer Flags (owner-requested 2026-09-29) — OPEN flags only, same
    // trimmed shape the daily-sheet/conversation `select`s return (not the
    // full CustomerFlag — no status/createdByName here, it's implicitly OPEN).
    flags?: { id: string; message: string; category: { id: string; name: string; color: string } }[];
  };
  productId: string;
  product?: { name: string; basePrice?: number };
  status: DeliveryStatusType;
  filledDropped: number;
  emptyReceived: number;
  /** Already-filled bottles received back from the customer (account closing, excess stock return). */
  filledReceived: number;
  cashCollected: number;
  /** Income tax the customer withheld at this stop. */
  taxDeducted?: number;
  // Customer Deposits (owner-requested 2026-09-29) — a driver collecting/
  // returning a security deposit at this stop. Entirely separate from
  // cashCollected/filledDropped above (posted to CustomerDeposit, never
  // touching financialBalance/BottleWallet). All optional/default 0.
  depositCashCollected?: number;
  depositBottlesCollected?: number;
  depositBottlesReturned?: number;
  depositProductId?: string | null;
  reason?: string | null;
  failureCategory?: string | null;
  photoKey?: string | null;
  pricePerBottle?: number;
  lastFilledDropped?: number | null;
  /** Last time filled bottles were actually delivered to this customer+product
   *  on a prior sheet (null if no such delivery exists yet). Sheet-header only. */
  lastFilledDeliveryAt?: string | null;
  deliveredAt?: string | null;
  /** First time this item was recorded off PENDING (any terminal status) — the
   *  route-timeline anchor the queue sorts on; null while still PENDING. */
  recordedAt?: string | null;
  editUnlockedBy?: string | null;
  editUnlockExpiresAt?: string | null;
  editRequestedAt?: string | null;
  whatsappSentAt?: string | null;
  whatsappStatus?: 'SENT' | 'FAILED' | 'SKIPPED' | null;
  whatsappError?: string | null;
  bottleBalanceAfter?: number | null;
  financialBalanceAfter?: number | null;
  // Communication Center summary (Phase 7) — replaces the old full `notes`
  // array; ConversationThread fetches full message history itself when the
  // card is expanded. pendingAckCount alone drives the requiresAck delivery
  // gate and the row chip's "N Pending ⚠" state.
  messageCount?: number;
  pendingAckCount?: number;
  deliveryType?: 'SCHEDULED' | 'ON_DEMAND';
  sourceOrderId?: string | null;
  isCorrection?: boolean;
  correctionAddedAt?: string | null;
  correctionNote?: string | null;
  /** Void Delivery — set when this stop was struck from the operational record.
   *  status is then 'VOIDED'; voidedBy is the actor (id + name). */
  voidedAt?: string | null;
  voidReason?: DeliveryVoidReason | null;
  voidNote?: string | null;
  voidedBy?: { id: string; name: string } | null;
  /** Bumped on each force-resubmit of a terminal-status item — drives the "Edited" row badge. */
  editCount?: number;
  lastEditedAt?: string | null;
  /** Trip this delivery was recorded during — null if no trip was active at record time (shown as "Unassigned"). */
  dailySheetLoadId?: string | null;
  /** Set only on items rendered via the source sheet's "Moved Out" tab (built
   * from DeliveryItemMoveLogEntry.item + its sibling fields) — where this
   * item is now and who sent it there. Absent everywhere else. */
  moveInfo?: {
    otherSheet: { id: string; date: string; van: { id: string; plateNumber: string } | null };
    movedBy: { id: string; name: string };
    movedAt: string;
  };
  /** Bottle Problem reports (damage/lost) filed against this delivery — shown
   *  read-only on the sheet-detail card regardless of open/closed state. */
  damageCases?: {
    id: string;
    caseType: 'DAMAGE' | 'LOST';
    status: 'REPORTED' | 'UNDER_REVIEW' | 'CHARGED' | 'WAIVED' | 'REVERSED';
    bottleCount: number;
    description?: string | null;
    lossReason?: 'CUSTOMER_NOT_RETURNED' | 'CUSTOMER_SAID_LOST' | 'WRONG_ADDRESS' | 'OTHER' | null;
    createdAt: string;
  }[];
}

export interface CustomerFinancialSummary {
  currentMonthPaid: number;
  prevMonthOutstanding: number;
  currentOutstanding: number;
}

/** Vendor-configurable Monthly Customer Collection Policy (minimum-collection floor). */
export interface CollectionPolicy {
  enabled: boolean;
  minOutstandingThreshold: number;
  minCollectionPercentage: number;
  allowedShortfall: number;
}

/**
 * Result of evaluating a delivery's cash collected against the vendor's
 * CollectionPolicy. `applies=false` means the policy is exempt for this
 * submission (see `reason`); `applies=true && satisfied=false` means the
 * driver must collect at least `requiredAmount` or set cash to 0.
 */
export interface CollectionPolicyResult {
  applies: boolean;
  satisfied: boolean;
  reason?: 'DISABLED' | 'NOT_MONTHLY' | 'BILLING_EXEMPT' | 'ZERO_CASH' | 'BELOW_THRESHOLD' | 'BELOW_MINIMUM';
  requiredAmount: number;
  collectedAmount: number;
  remainingPreviousOutstanding: number;
}

/**
 * Vendor-configurable Cash Customer Collection Policy (proportional-settlement
 * credit control, docs/features/cash-customer-collection-policy.md). No stored
 * credit window — `allowedCreditDeliveries` (N) plus the customer's own live
 * balance/charge determine the required amount: required = exposure/(N+1),
 * rounded down to the nearest ₨10, with an optional absolute `maxOutstandingCeiling`.
 */
export interface CashCollectionPolicy {
  enabled: boolean;
  allowedCreditDeliveries: number;
  minExposureFloor: number;
  maxOutstandingCeiling: number | null;
}

/**
 * Result of evaluating a delivery's cash collected against the vendor's
 * CashCollectionPolicy. `applies=false` means the policy is exempt for this
 * submission (see `reason`); `applies=true && satisfied=false` means the
 * driver must collect at least `requiredAmount`.
 */
export interface CashCollectionPolicyResult {
  applies: boolean;
  satisfied: boolean;
  reason?: 'DISABLED' | 'NOT_CASH' | 'BILLING_EXEMPT' | 'NO_CHARGE' | 'WITHIN_FLOOR' | 'BELOW_MINIMUM';
  requiredAmount: number;
  collectedAmount: number;
  currentBalance: number;
  chargeAmount: number;
  exposure: number;
  projectedBalance: number;
  allowedCreditDeliveries: number;
}

/** Response of GET /collection-policy/cash/impact (§8.1, §12) — a live, read-only rollout preview. */
export interface CashCollectionPolicyImpact {
  wouldOwePayment: number;
  wouldOweOverThreshold: number;
  totalActiveCashCustomers: number;
}

export interface CustomerDeliveryHistoryItem {
  id: string;
  productId: string;
  filledDropped: number;
  emptyReceived: number;
  filledReceived: number;
  cashCollected: number;
  taxDeducted?: number;
  pricePerBottle: number;
  bottleBalanceAfter: number | null;
  financialBalanceAfter: number | null;
  deliveredAt: string | null;
  dailySheet: { date: string };
  // Live wallet fallback so bottle balance never renders as a dash — see
  // delivery-items-list.tsx's CustomerHistorySection.
  customer: { wallets: { productId: string; balance: number }[] };
}

export interface LoadTrip {
  id: string;
  tripNumber: number;
  loadedFilled: number;
  returnedFilled: number;
  collectedEmpty: number;
  damagedOnVan: number;
  leakedOnVan: number;
  startedAt: string;
  endedAt: string | null;
  /** Trip Edit-Unlock — mirrors DeliveryItem's own editUnlockedBy/editUnlockExpiresAt/editRequestedAt/editCount/lastEditedAt. */
  editUnlockedBy?: string | null;
  editUnlockExpiresAt?: string | null;
  editRequestedAt?: string | null;
  editCount?: number;
  lastEditedAt?: string | null;
}

export interface SheetExpense {
  id: string;
  category: string;
  amount: number;
  paidFromCash: boolean;
  description: string;
  date: string;
  vanId: string | null;
  van: { id: string; plateNumber: string } | null;
  createdBy: { id: string; name: string };
  /** Set for category EXTRA_LABOUR — the labourer who was paid. */
  extraLabourId?: string | null;
  extraLabour?: { id: string; name: string } | null;
  /** Trip this expense was recorded during — null if no trip was active at record time. Auto-set server-side. */
  dailySheetLoadId?: string | null;
  /** Set when this row was spawned by a FuelLog (FuelLogService.create) — editing must route to
   *  the FuelLog's own form (odometer lives there, not on Expense), never the generic expense dialogs. */
  fuelLog?: {
    id: string;
    litersFilled?: number;
    odometerAtFill?: number;
    fuelStation?: string | null;
    vehicle?: { id: string; plateNumber: string };
  } | null;
  /** Set when this row was spawned by a Vehicle Maintenance record — managed from that record, not the generic dialogs. */
  vehicleServiceRecord?: { id: string } | null;
}

export type CrewRole = 'DRIVER' | 'SALESMAN' | 'LOADER';

export interface SheetCrewMember {
  id: string;
  userId: string;
  role: CrewRole;
  user: { id: string; name: string; role: string };
}

export type CrewCashCategory =
  | 'MEAL'
  | 'TEA'
  | 'WATER'
  | 'SNACKS'
  | 'OPERATIONAL_CASH'
  | 'EMERGENCY_CASH'
  | 'OTHER';

/**
 * Crew Cash Distribution — docs/features/crew-operational-cash-distribution.md.
 * Mirrors the `CrewCashDistribution` row as returned by `listForSheet`. The
 * recipient can be ANY active employee (not just the sheet's crew), so the
 * server joins `employee`/`createdBy` names; they are optional only because the
 * create/update/correct responses return the bare row.
 */
export interface CrewCashEntry {
  id: string;
  dailySheetId: string;
  distributedById: string;
  employeeId: string;
  category: CrewCashCategory;
  amount: number;
  notes: string | null;
  photoKeys: string[];
  date: string;
  requiresApproval: boolean;
  approvedById: string | null;
  approvedAt: string | null;
  syncedAt: string | null;
  syncedLedgerEntryId: string | null;
  /** false = paid by bank/online (not deducted from the sheet's cash hand-in). */
  paidFromCash?: boolean;
  createdById: string;
  version: number;
  createdAt: string;
  updatedAt: string;
  employee?: { id: string; name: string };
  createdBy?: { id: string; name: string };
}

/**
 * Crew Cash recorded WITHOUT a Daily Sheet (owner-requested 2026-09-18) — see
 * StandaloneCrewCashExpense in schema.prisma. Vendor-wide cash tier, same
 * shape as CrewCashEntry but with named relations included (list is
 * vendor-wide, not resolved against a single sheet's known crew).
 */
export interface StandaloneCrewCashEntry {
  id: string;
  employeeId: string;
  employee: { id: string; name: string };
  category: CrewCashCategory;
  amount: number;
  notes: string | null;
  date: string;
  status: 'ACTIVE' | 'VOIDED';
  staffLedgerEntryId: string;
  createdById: string;
  createdBy: { id: string; name: string };
  voidedById: string | null;
  voidedBy: { id: string; name: string } | null;
  voidedAt: string | null;
  voidReason: string | null;
  createdAt: string;
  updatedAt: string;
}

// ── Fleet Operations & Vehicle Intelligence (Phase 1) ──────────────────────────
// docs/features/fleet-operations-vehicle-intelligence.md. Enum unions live in
// ./fleet.ts alongside the checklist/interval config; response shapes live here
// next to the rest of the API response contracts.
import type {
  VehicleFuelType,
  VehicleOwnershipType,
  VehicleOperationalStatus,
  VehicleDocumentType,
  VehicleCheckType,
  VehicleServiceType,
  ChecklistItemResult,
  VehicleMaintenanceUrgency,
} from './fleet';

export interface VehicleProfileEntry {
  id: string;
  vehicleId: string;
  make: string | null;
  model: string | null;
  year: number | null;
  color: string | null;
  chassisNumber: string | null;
  engineNumber: string | null;
  fuelType: VehicleFuelType | null;
  transmissionType: string | null;
  loadCapacityKg: number | null;
  seatingCapacity: number | null;
  ownershipType: VehicleOwnershipType | null;
  purchaseDate: string | null;
  purchaseCost: number | null;
  supplierName: string | null;
  operationalStatus: VehicleOperationalStatus;
  currentOdometer: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface VehicleDocumentEntry {
  id: string;
  vehicleId: string;
  type: VehicleDocumentType;
  documentNumber: string | null;
  issuingAuthority: string | null;
  issueDate: string | null;
  expiryDate: string | null;
  fileKey: string | null;
  reminderDaysBefore: number;
  notes: string | null;
  isActive: boolean;
  createdBy: { id: string; name: string };
  createdAt: string;
  updatedAt: string;
}

export interface VehicleDailyCheckEntry {
  id: string;
  // Route/slot this trip belongs to — unchanged by the §17 Amendment.
  vanId: string;
  // Physical vehicle actually checked (§17 Amendment, 2026-08-21) — nullable
  // because historical rows can't retroactively say which truck it was.
  vehicleId: string | null;
  // The physical vehicle's real registration/plate, resolved from vehicleId.
  // Null on legacy rows with no linked vehicle — callers fall back to the
  // van's display label in that case.
  vehicle: { id: string; plateNumber: string } | null;
  dailySheetId: string;
  checkType: VehicleCheckType;
  odometerReading: number;
  odometerPhotoKey: string | null;
  fuelGaugeLevel: number | null;
  checklistResults: ChecklistItemResult[];
  hasCriticalFailure: boolean;
  criticalOverrideNote: string | null;
  criticalOverrideById: string | null;
  criticalOverrideAt: string | null;
  odometerContinuityFlag: boolean;
  continuityNote: string | null;
  damageNoted: boolean;
  damageNote: string | null;
  damagePhotoKeys: string[];
  note: string | null;
  recordedBy: { id: string; name: string };
  recordedAt: string;
  // Odometer Correction (2026-08-23) — originalOdometerReading is set once,
  // on the first edit only, so its presence (non-null) is itself the "was
  // this corrected?" signal.
  originalOdometerReading: number | null;
  odometerEditedBy: { id: string; name: string } | null;
  odometerEditedAt: string | null;
  odometerEditReason: string | null;
}

/**
 * One day's meter-reading row for a vehicle — a DailySheet's START/END check
 * pair folded together with the day's distance, the driver who ran the trip
 * and the van/route slot it served. Powers the Fleet detail page's "Meter
 * Readings" tab. `start`/`end` are null when that end of the trip was never
 * recorded (lone START = trip still running or END skipped).
 */
export interface VehicleCheckHistoryEntry {
  dailySheetId: string;
  date: string;
  sheetKind: 'ROUTE' | 'WALK_IN';
  van: { id: string; plateNumber: string };
  driver: { id: string; name: string };
  distanceKm: number | null;
  start: VehicleDailyCheckEntry | null;
  end: VehicleDailyCheckEntry | null;
}

export interface FuelLogEntry {
  id: string;
  vehicleId: string;
  dailySheetId: string | null;
  date: string;
  odometerAtFill: number;
  litersFilled: number;
  amountPaid: number;
  paidFromCash: boolean;
  // Fuel Card Wallet (owner-requested 2026-09-15) — set when this fill was
  // paid from a specific registered FuelCard.
  fuelCardId: string | null;
  fuelCard: { id: string; name: string } | null;
  // Sheet the fill was logged on (null for Fleet-page fills) + list-only derived figures.
  dailySheet?: { id: string; date: string; van: { id: string; plateNumber: string } } | null;
  pricePerLiter?: number | null;
  kmSinceLastFill?: number | null;
  kmPerLiter?: number | null;
  isFullTank: boolean;
  fuelStation: string | null;
  receiptPhotoKey: string | null;
  notes: string | null;
  expenseId: string | null;
  recordedBy: { id: string; name: string };
  createdAt: string;
  updatedAt: string;
}

/** One entry of the vendor's service-type catalogue (Record Service dropdown). */
export interface VehicleServiceTypeEntry {
  id: string;
  key: string;
  label: string;
  defaultIntervalKm: number | null;
  defaultIntervalDays: number | null;
  /** Undeletable fallback ("Other"). */
  isSystem: boolean;
  /** Service records that use this type — a type can only be removed at 0. */
  usageCount: number;
}

/** One WhatsApp recipient on the vendor's Fleet alert list (document expiry / maintenance due sweep). */
export interface FleetAlertRecipientEntry {
  id: string;
  name: string;
  phone: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface VehicleMaintenanceRuleEntry {
  id: string;
  vehicleId: string;
  serviceType: VehicleServiceType;
  intervalKm: number | null;
  intervalDays: number | null;
  isActive: boolean;
}

export interface VehicleServiceRecordEntry {
  id: string;
  vehicleId: string;
  serviceType: VehicleServiceType;
  performedAtOdometer: number;
  performedAtDate: string;
  cost: number;
  workshopName: string | null;
  invoicePhotoKey: string | null;
  partsReplaced: string | null;
  notes: string | null;
  expenseId: string | null;
  /** The linked Expense's payment flag (false = bank/online). */
  expense?: { paidFromCash: boolean; dailySheetId?: string | null } | null;
  recordedBy: { id: string; name: string };
  createdAt: string;
}

/** Computed at read-time from the latest VehicleServiceRecord vs. the rule — never cached. */
export interface VehicleMaintenanceStatusEntry {
  ruleId: string;
  vehicleId: string;
  serviceType: VehicleServiceType;
  label: string;
  intervalKm: number | null;
  intervalDays: number | null;
  lastServiceOdometer: number | null;
  lastServiceDate: string | null;
  dueAtOdometer: number | null;
  dueAtDate: string | null;
  kmRemaining: number | null;
  daysRemaining: number | null;
  urgency: VehicleMaintenanceUrgency;
}

export interface VehicleFleetSummaryEntry {
  vehicleId: string;
  plateNumber: string;
  operationalStatus: VehicleOperationalStatus;
  currentOdometer: number;
  overdueCount: number;
  dueCount: number;
  expiringDocumentCount: number;
  costThisMonth: number;
}

export interface SheetDetail {
  id: string;
  date: string;
  isClosed: boolean;
  vendorId: string;
  // Walk-in / Self-Pickup Delivery (docs/features/walk-in-delivery.md) — 'ROUTE'
  // for every generation-pipeline sheet, 'WALK_IN' for the synthetic per-vendor-
  // per-date sheet off-route deliveries are appended to (no van/odometer/trip).
  kind?: 'ROUTE' | 'WALK_IN';
  filledOutCount: number;
  vanId: string | null;
  driverId: string | null;
  route: { id: string; name: string } | null;
  van: { id: string; plateNumber: string } | null;
  driver: { id: string; name: string } | null;
  // The sheet's salesman (DailySheet.salesmanId, always set). Every operational
  // screen shows this; `driver` is only for fleet flows.
  salesmanId: string | null;
  salesman: { id: string; name: string } | null;
  // Loaders only — the salesman is not a crew row.
  crew: SheetCrewMember[];
  crewConfirmed: boolean;
  crewConfirmedAt: string | null;
  crewConfirmedBy: { id: string; name: string } | null;
  // Soft Close (Amendment R9) — null when the sheet was never soft-closed
  // (either still open, or closed the legacy direct way by Staff/Admin).
  closureStatus: 'PENDING_APPROVAL' | 'APPROVED' | 'REJECTED' | null;
  closureRequestedAt: string | null;
  closureRequestedBy: { id: string; name: string } | null;
  closureApprovedAt: string | null;
  closureApprovedBy: { id: string; name: string } | null;
  closureRejectedAt: string | null;
  closureRejectedBy: { id: string; name: string } | null;
  closureRejectionReason: string | null;
  items: DeliveryItem[];
  loads: LoadTrip[];
  expenses: SheetExpense[];
  collectionPolicy?: CollectionPolicy;
  cashCollectionPolicy?: CashCollectionPolicy;
  /** Customer Move/Transfer footprint — this sheet as the source of the move. */
  movedOutLogs: DeliveryItemMoveLogEntry[];
  /** Customer Move/Transfer footprint — this sheet as the destination of the move. */
  movedInLogs: DeliveryItemMoveLogEntry[];
  crewCashDistributions: SheetCrewCashDistribution[];
  /** Salary advances paid out of the van's cash (ACTIVE rows only) — deducted from the hand-in like crew cash. Absent on older backends. */
  sheetAdvances?: SheetAdvanceEntry[];
  /**
   * Post-Close Divergence Banner (Option C). Present only on a CLOSED sheet
   * whose `cashExpected` snapshot was taken at close time. `diverged` is true
   * when a post-close void / delivery correction / trip check-in correction has
   * moved the live reconciliation away from that frozen snapshot. Purely
   * informational — no figure on the sheet is changed. Missing == not diverged.
   */
  postCloseDivergence?: {
    diverged: boolean;
    cashExpectedAtClose?: number;
    cashExpectedNow?: number;
    cashDelta?: number;
    reasons?: string[];
  };
}

/**
 * One Daily Sheet advance as returned inside GET /daily-sheets/:id (owner-requested
 * 2026-10-01) — salary handed to an employee out of the van's cash. Deducted from the
 * sheet's cash hand-in; its payroll twin (`staffLedgerEntry`) is what the employee is
 * charged on. Only ACTIVE rows are ever returned.
 */
export interface SheetAdvanceEntry {
  id: string;
  dailySheetId: string;
  employeeId: string;
  employee: { id: string; name: string };
  amount: number;
  notes: string | null;
  date: string;
  status: 'ACTIVE' | 'VOIDED';
  version: number;
  createdById: string;
  createdBy: { id: string; name: string };
  /** Trip this advance was recorded during — null if no trip was active at record time. */
  dailySheetLoadId?: string | null;
  /** The employee's payroll-ledger twin: PENDING = awaiting approval on the Payroll page; `payrollEntryId` set = rolled into a locked period. */
  staffLedgerEntry?: { id: string; status: 'PENDING' | 'POSTED' | 'VOIDED'; payrollEntryId: string | null };
}

/** One Crew Cash Distribution row as returned by GET /daily-sheets/:id (nested
 * employee/distributedBy, unlike the flat-id shape CrewCashEntry gets from the
 * dedicated crew-cash endpoint). Powers the Trip Cards' "Expenses" total —
 * crew cash has no paidFromCash toggle (always physical van cash, see the
 * schema comment on CrewCashDistribution.dailySheetLoadId), so every row is
 * deductible. */
export interface SheetCrewCashDistribution {
  id: string;
  employeeId: string;
  employee: { id: string; name: string };
  distributedById: string;
  distributedBy: { id: string; name: string };
  category: string;
  amount: number;
  notes: string | null;
  date: string;
  requiresApproval: boolean;
  approvedById: string | null;
  approvedAt: string | null;
  syncedAt: string | null;
  /** false = paid by bank/online (not deducted from the sheet's cash hand-in). */
  paidFromCash?: boolean;
  /** Trip this crew cash was recorded during — null if no trip was active at record time. Auto-set server-side. */
  dailySheetLoadId?: string | null;
}

/** One row of the Customer Move/Transfer footprint (DeliveryItemMoveLog) —
 * shared shape for both movedOutLogs (fromSheet = this sheet) and
 * movedInLogs (toSheet = this sheet); `otherSheet` always refers to whichever
 * of the pair ISN'T this sheet, so the frontend never has to branch on which
 * list it came from to render "moved between X and Y". */
/** Why a delivery was moved to another van's sheet (Van Breakdown / Reassign Remaining). */
export type MoveReason =
  | 'VAN_BREAKDOWN'
  | 'DRIVER_UNAVAILABLE'
  | 'OVERLOAD'
  | 'STOCK_SHORTAGE'
  | 'ROUTE_REBALANCE'
  | 'OTHER';

export interface DeliveryItemMoveLogEntry {
  id: string;
  itemId: string;
  /** Absent/null on moves made before reasons existed. */
  reason?: MoveReason | null;
  note?: string | null;
  /** Shared by every row written by one Reassign Remaining action. */
  batchId?: string | null;
  customer: { id: string; name: string; customerCode: string };
  otherSheet: { id: string; date: string; van: { id: string; plateNumber: string } | null };
  movedBy: { id: string; name: string };
  movedAt: string;
  /** Only populated on movedOutLogs — the full item, current state included
   * (it may have progressed past PENDING on the destination sheet since the
   * move). Powers the source sheet's "Moved Out" tab, rendered through the
   * same delivery card as every other tab. Absent on movedInLogs, which only
   * needs the lighter fields above for its row badge. */
  item?: DeliveryItem;
}

/** One entry from GET /daily-sheets/items/:id/history (a generic AuditLog row scoped to one DailySheetItem). */
export interface DeliveryItemHistoryEntry {
  id: string;
  action: 'DELIVERY_SUBMIT' | 'DELIVERY_EDIT_OVERRIDE' | 'DELIVERY_EDIT_UNLOCK' | 'COLLECTION_POLICY_ZERO_CASH' | string;
  userId?: string | null;
  userName?: string | null;
  createdAt: string;
  changes?: {
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
  } | null;
}

export type SheetAuditCategory =
  | 'CREATE'
  | 'EDIT'
  | 'CORRECTION'
  | 'VOID'
  | 'DELETE'
  | 'CLOSE'
  | 'CREW'
  | 'MOVE'
  | 'ACK'
  | 'DISCREPANCY'
  | 'OTHER';

/**
 * One normalized activity entry for a single Daily Sheet — the union of every
 * existing audit source (generic AuditLog, CrewCashDistributionAuditLog,
 * SheetDiscrepancyCaseAuditLog, DamageCaseAuditLog, DeliveryItemMoveLog) plus
 * synthesized entries for events with no durable log row (vehicle checks).
 * Returned by GET /daily-sheets/:id/audit-log, newest first.
 */
export interface SheetAuditLogEntry {
  id: string;
  at: string; // ISO
  source: 'AUDIT_LOG' | 'CREW_CASH' | 'DISCREPANCY_CASE' | 'DAMAGE_CASE' | 'MOVE_LOG' | 'VEHICLE_CHECK';
  action: string; // raw action string, preserved
  actionLabel: string; // human-readable
  category: SheetAuditCategory;
  entity: string; // 'Delivery' | 'Expense' | 'Crew Cash' | 'Trip' | 'Sheet' | 'Vehicle Check' | 'Discrepancy Case' | 'Damage Case' | 'Message'
  entityId: string | null;
  entityLabel: string | null; // e.g. customer "Ali Traders (C-012)" / "Trip 2"
  actorId: string | null;
  actorName: string | null;
  actorRole: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason: string | null;
}

export interface VanSummary {
  id: string;
  plateNumber: string;
}

export interface DriverSummary {
  id: string;
  name: string;
}

// ---------------------------------------------------------------------------
// Payroll — docs/features/staff-payroll-financial-management.md.
// ---------------------------------------------------------------------------

/**
 * Creatable categories only — REVERSAL/CORRECTION/CREW_CASH are system-generated,
 * never chosen through the Log Ledger Entry dialog (mirrors
 * `CREATABLE_LEDGER_CATEGORIES` in the backend's `create-staff-ledger-entry.dto.ts`).
 */
export type CreatableStaffLedgerCategory =
  | 'ADVANCE'
  | 'EXPENSE_REIMBURSEMENT'
  | 'BONUS'
  | 'INCENTIVE'
  | 'OVERTIME'
  | 'PENALTY'
  | 'DEDUCTION'
  | 'LEAVE_UNPAID'
  | 'LEAVE_PAID'
  | 'ADJUSTMENT';

/**
 * ADVANCE_DISBURSEMENT/ADVANCE_RECOVERY (Advance Installments, 2026-09-24) are
 * system-generated only too — produced exclusively by the advance-plan
 * endpoints (create/collect), never chosen through the Log Ledger Entry
 * dialog — but they DO appear as raw rows in the read-only Financial Timeline,
 * so the full union needs them.
 */
export type StaffLedgerCategory =
  | CreatableStaffLedgerCategory
  | 'REVERSAL'
  | 'CORRECTION'
  | 'CREW_CASH'
  | 'ADVANCE_DISBURSEMENT'
  | 'ADVANCE_RECOVERY';

export type LedgerEntryStatus = 'PENDING' | 'POSTED' | 'VOIDED';

/** Mirrors the raw `StaffLedgerEntry` row as returned by the ledger endpoints (no relations joined). */
export interface StaffLedgerEntry {
  id: string;
  vendorId: string;
  userId: string;
  category: StaffLedgerCategory;
  /** Signed whole rupees — positive = credit toward employee, negative = debit against employee. */
  amount: number;
  effectiveDate: string;
  description: string | null;
  status: LedgerEntryStatus;
  createdById: string;
  approvedById: string | null;
  approvedAt: string | null;
  /** Set once this entry is rolled into a locked payroll period; null while still "open". */
  payrollEntryId: string | null;
  reversedEntryId: string | null;
  /** Linked Penalty (owner-approved 2026-09-25) — set together, only by the linked-penalty create path. */
  linkedCustomerId: string | null;
  linkedCustomer?: { id: string; name: string; customerCode: string } | null;
  causedCustomerAdjustmentId: string | null;
  /** ADVANCE only: false = paid by bank/online (not an office cash-out). */
  paidFromCash?: boolean;
  /**
   * "Deduct next month" - when set, payroll counts this entry in the period containing THIS date instead of
   * `effectiveDate` (which, and therefore the Cash Ledger, is left untouched). Null = not deferred.
   */
  payrollAttributionDate?: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * Staff Attendance & Wage Types Phase 3. `SalaryStructure.baseAmount` is
 * reinterpreted by frequency — MONTHLY: monthly salary (unchanged); DAILY: a
 * daily rate; WEEKLY: a rate per 7-calendar-day week. No separate rate field.
 */
export type PayFrequency = 'MONTHLY' | 'WEEKLY' | 'DAILY';

export type AttendanceStatus = 'PRESENT' | 'ABSENT' | 'HALF_DAY' | 'LEAVE' | 'WEEKLY_OFF';
export type AttendanceSource = 'CREW_CONFIRM' | 'MANUAL' | 'AUTO_WEEKLY_OFF';

/**
 * Mirrors the raw `StaffAttendance` row (Staff Attendance & Wage Types Phase 1).
 * Operational per-employee-per-day record. `leaveLedgerEntryId` is set only for
 * an ABSENT / HALF_DAY marking that spawned a LEAVE_UNPAID `StaffLedgerEntry`.
 */
export interface StaffAttendance {
  id: string;
  vendorId: string;
  userId: string;
  /** Midnight-UTC of the attended calendar day. */
  date: string;
  status: AttendanceStatus;
  source: AttendanceSource;
  dailySheetId: string | null;
  note: string | null;
  /** Required on a MANUAL PRESENT marking; null otherwise. See `AttendanceCategory`. */
  categoryId: string | null;
  markedById: string;
  leaveLedgerEntryId: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

/**
 * Per-vendor, admin-managed reason catalogue for a manual PRESENT marking
 * that isn't regular crew duty (e.g. "Office — other business") — see the
 * schema comment on `StaffAttendance.categoryId`. No built-ins; vendors
 * create their own from the Mark Attendance dialog.
 */
export interface AttendanceCategory {
  id: string;
  vendorId: string;
  name: string;
  isActive: boolean;
  createdAt: string;
  /** Number of StaffAttendance rows referencing this category — blocks delete when > 0. */
  usageCount: number;
}

/** Mirrors the raw `SalaryStructure` row. */
export interface SalaryStructure {
  id: string;
  vendorId: string;
  userId: string;
  baseAmount: number;
  payFrequency: PayFrequency;
  effectiveFrom: string;
  effectiveTo: string | null;
  recurringLineItems: Array<Record<string, unknown>> | null;
  createdById: string;
  createdAt: string;
  /** Void (owner-requested 2026-09-25) — null unless this row was voided (a wrong amount/date correction). Never deleted, stays visible for audit. */
  voidedAt: string | null;
  voidedById: string | null;
  voidReason: string | null;
}

export type PayrollPeriodStatus = 'OPEN' | 'REVIEW' | 'LOCKED' | 'PAID';

/** Mirrors the raw `PayrollPeriod` row, e.g. from `POST /payroll/periods/open`. */
export interface PayrollPeriod {
  id: string;
  vendorId: string;
  periodLabel: string;
  startDate: string;
  endDate: string;
  status: PayrollPeriodStatus;
  lockedAt: string | null;
  lockedById: string | null;
  paidAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type PayrollEntryStatus = 'DRAFT' | 'UNDER_REVIEW' | 'APPROVED' | 'LOCKED' | 'SETTLED';

/** `PayrollEntry` row as returned by `GET /payroll/periods/:periodId/entries` (includes the employee relation). */
export interface PayrollEntry {
  id: string;
  periodId: string;
  userId: string;
  vendorId: string;
  baseSalary: number;
  bonuses: number;
  overtime: number;
  incentives: number;
  advances: number;
  expenses: number;
  penalties: number;
  otherDeductions: number;
  carryForwardIn: number;
  /**
   * Max-deduction ceiling bookkeeping (Payroll Settings). `deferredOut` = deduction NOT charged this period
   * because it exceeded the ceiling; `deferredIn` = the previous period's `deferredOut`, charged now.
   * Both 0 while the ceiling is off.
   */
  deferredIn: number;
  deferredOut: number;
  finalPayable: number;
  status: PayrollEntryStatus;
  managerNotes: string | null;
  approvedById: string | null;
  approvedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  user: { id: string; name: string; role: string };
  /**
   * Monthly Payroll row-level review signals — present only on `GET
   * /payroll/periods/:periodId/entries` (the table view), absent on other
   * reads (e.g. `getEntryBreakdown`'s embedded `entry`). All three are
   * existence/count checks, not derived amounts.
   */
  unmarkedAttendanceDays?: number;
  /** Absent / half-day days (MONTHLY employees) with no paid/unpaid decision yet - same table-view read only. */
  pendingAbsenceDays?: number;
  hasPendingInstallment?: boolean;
  hasUnreflectedChanges?: boolean;
  /** Sum of `Settlement` rows against this entry — present only on the same table-view read as above. */
  settledAmount?: number;
}

export type SettlementMethod = 'CASH' | 'BANK_TRANSFER' | 'CHEQUE';

/** Mirrors the raw `Settlement` row as returned by `GET /payroll/entries/:id/settlements`. */
export interface Settlement {
  id: string;
  payrollEntryId: string;
  vendorId: string;
  amount: number;
  method: SettlementMethod;
  referenceNote: string | null;
  paidById: string;
  paidAt: string;
  createdAt: string;
}

// ---------------------------------------------------------------------------
// Advance Installments (owner-requested 2026-09-24) — a StaffAdvancePlan turns
// a cash advance into a real loan: the full principal is disbursed once, then
// recovered over however many periods it actually takes via
// StaffAdvanceInstallment rows an admin Collects or Skips each period.
// ---------------------------------------------------------------------------

export type AdvancePlanStatus = 'ACTIVE' | 'COMPLETED' | 'CANCELLED';
export type AdvanceInstallmentStatus = 'PENDING' | 'COLLECTED' | 'SKIPPED';

/** Mirrors the raw `StaffAdvancePlan` row, with `remainingBalance` computed server-side (never stored). */
export interface StaffAdvancePlan {
  id: string;
  vendorId: string;
  userId: string;
  principalAmount: number;
  defaultInstallmentAmount: number;
  disbursedAt: string;
  disbursementLedgerEntryId: string;
  status: AdvancePlanStatus;
  note: string | null;
  createdById: string;
  createdAt: string;
  updatedAt: string;
  /** Write-off / forgive (owner-requested 2026-09-25) — set only when status is CANCELLED. */
  cancelledAt: string | null;
  cancelledById: string | null;
  cancelReason: string | null;
  /** principalAmount − Σ(COLLECTED installments' actualAmount) — always derived, never stored. */
  remainingBalance: number;
}

/** Mirrors the raw `StaffAdvanceInstallment` row. */
export interface StaffAdvanceInstallment {
  id: string;
  vendorId: string;
  planId: string;
  periodId: string;
  scheduledAmount: number;
  actualAmount: number | null;
  status: AdvanceInstallmentStatus;
  ledgerEntryId: string | null;
  decidedById: string | null;
  decidedAt: string | null;
  createdAt: string;
}

/** `StaffAdvancePlan` scoped to one payroll period — this period's installment (if generated yet), for the draft-click breakdown dialog. */
export interface StaffAdvancePlanWithPeriodInstallment extends StaffAdvancePlan {
  installment: StaffAdvanceInstallment | null;
}
