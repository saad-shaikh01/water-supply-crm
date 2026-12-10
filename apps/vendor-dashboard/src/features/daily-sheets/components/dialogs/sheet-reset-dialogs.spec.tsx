import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';
import type { LoadTrip, SheetResetPreview } from '@water-supply-crm/types';
import { dailySheetsApi } from '../../api/daily-sheets.api';
import { ResetSheetDialog } from './reset-sheet-dialog';
import { DeleteSheetDialog } from './delete-sheet-dialog';
import { TripActionDialog } from './trip-action-dialog';
import { LoadTripsSection } from '../load-trips-section';

jest.mock('../../api/daily-sheets.api', () => ({
  dailySheetsApi: {
    getResetPreview: jest.fn(),
    resetSheet: jest.fn(),
    getDeletePreview: jest.fn(),
    deleteSheet: jest.fn(),
    reopenTrip: jest.fn(),
    deleteTrip: jest.fn(),
  },
}));
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock('../../../../components/shared/status-badge', () => ({ StatusBadge: () => null }));

const api = dailySheetsApi as unknown as Record<string, jest.Mock>;

const resetPreview = (o: Partial<SheetResetPreview> = {}): SheetResetPreview => ({
  canReset: true,
  blockers: [],
  stopsToReset: 3,
  deliveredStops: 2,
  unsuccessfulStops: 1,
  voidedStops: 0,
  bottlesDropped: 7,
  emptiesReceived: 4,
  filledReceived: 0,
  cashCollected: 1250,
  depositCashCollected: 0,
  receiptsAlreadySent: 2,
  tripCount: 1,
  hasActiveTrip: false,
  ...o,
});

const trip = (o: Partial<LoadTrip> = {}) =>
  ({
    id: 'load-1',
    dailySheetId: 'sheet-1',
    tripNumber: 1,
    loadedFilled: 20,
    returnedFilled: 5,
    collectedEmpty: 8,
    damagedOnVan: 0,
    leakedOnVan: 0,
    startedAt: '2026-12-01T05:00:00.000Z',
    endedAt: '2026-12-01T09:00:00.000Z',
    ...o,
  }) as LoadTrip;

const wrap = (ui: React.ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
};

const button = (name: RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;
const reasonBox = () => screen.getByLabelText(/reason/i) as HTMLTextAreaElement;
const type = (value: string) => fireEvent.change(reasonBox(), { target: { value } });
const apiError = (message: string) => Object.assign(new Error(message), { response: { data: { message } } });

beforeEach(() => jest.clearAllMocks());

describe('ResetSheetDialog', () => {
  it('shows what will be undone and needs a reason before it can run', async () => {
    api.getResetPreview.mockResolvedValue(resetPreview());
    api.resetSheet.mockResolvedValue(resetPreview());
    const onClose = jest.fn();
    wrap(<ResetSheetDialog open onClose={onClose} sheetId="sheet-1" />);

    await screen.findByText('Stops to clear');
    const text = screen.getByRole('dialog').textContent ?? '';
    expect(text).toContain('₨1,250');
    expect(text).toMatch(/2 WhatsApp receipts have already\s+reached customers/);
    expect(text).toMatch(/reopen the latest trip/i);
    expect(button(/^reset sheet$/i).disabled).toBe(true);
    type('  ab ');
    expect(button(/^reset sheet$/i).disabled).toBe(true);
    type('  wrong entries  ');
    fireEvent.click(button(/^reset sheet$/i));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api.resetSheet).toHaveBeenCalledTimes(1);
    expect(api.resetSheet).toHaveBeenCalledWith('sheet-1', 'wrong entries');
    expect(toast.success).toHaveBeenCalledWith(expect.stringContaining('Reopen the latest trip'));
  });

  it('lists blockers, offers no reason box and cannot be confirmed', async () => {
    api.getResetPreview.mockResolvedValue(
      resetPreview({ canReset: false, blockers: ['Customer 1: bottle balance is 0.'] }),
    );
    wrap(<ResetSheetDialog open onClose={jest.fn()} sheetId="sheet-1" />);

    await screen.findByText('Customer 1: bottle balance is 0.');
    expect(screen.queryByLabelText(/reason/i)).toBeNull();
    expect(button(/^reset sheet$/i).disabled).toBe(true);
    expect(screen.queryByText('Stops to clear')).toBeNull();
  });

  it('cannot be confirmed when the preview fails', async () => {
    api.getResetPreview.mockRejectedValue(apiError('nope'));
    wrap(<ResetSheetDialog open onClose={jest.fn()} sheetId="sheet-1" />);

    await screen.findByText(/Could not check this sheet/);
    expect(button(/^reset sheet$/i).disabled).toBe(true);
  });

  it('stays open and shows the server reason when the reset is refused, without retrying', async () => {
    api.getResetPreview.mockResolvedValue(resetPreview());
    api.resetSheet.mockRejectedValue(apiError('This sheet is closed.'));
    const onClose = jest.fn();
    wrap(<ResetSheetDialog open onClose={onClose} sheetId="sheet-1" />);
    await screen.findByText('Stops to clear');
    type('wrong entries');
    fireEvent.click(button(/^reset sheet$/i));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('This sheet is closed.'));
    expect(onClose).not.toHaveBeenCalled();
    expect(api.resetSheet).toHaveBeenCalledTimes(1);
  });

  it('asks for nothing while closed', () => {
    wrap(<ResetSheetDialog open={false} onClose={jest.fn()} sheetId="sheet-1" />);
    expect(api.getResetPreview).not.toHaveBeenCalled();
  });
});

describe('DeleteSheetDialog', () => {
  it('explains what is handed back, deletes with the reason and reports it', async () => {
    api.getDeletePreview.mockResolvedValue({
      canDelete: true, blockers: [], stopCount: 12, ordersToRequeue: 2, carriedStopsToRestore: 1, vehicleCheckCount: 0, odometerRollbacks: [],
    });
    api.deleteSheet.mockResolvedValue({ deleted: true });
    const onDeleted = jest.fn();
    wrap(<DeleteSheetDialog open onClose={jest.fn()} sheetId="sheet-1" onDeleted={onDeleted} />);

    await screen.findByText(/12 stops will be permanently deleted/);
    expect(screen.getByText(/2 on-demand order\(s\)/)).toBeTruthy();
    expect(screen.getByText(/1 rescheduled stop\(s\)/)).toBeTruthy();
    type('generated by mistake');
    fireEvent.click(button(/^delete sheet$/i));

    await waitFor(() => expect(onDeleted).toHaveBeenCalled());
    expect(api.deleteSheet).toHaveBeenCalledWith('sheet-1', 'generated by mistake');
  });

  it('shows why it cannot be deleted', async () => {
    api.getDeletePreview.mockResolvedValue({
      canDelete: false, blockers: ['The sheet has trips — delete them first (1).'],
      stopCount: 12, ordersToRequeue: 0, carriedStopsToRestore: 0, vehicleCheckCount: 0, odometerRollbacks: [],
    });
    wrap(<DeleteSheetDialog open onClose={jest.fn()} sheetId="sheet-1" onDeleted={jest.fn()} />);

    await screen.findByText(/delete them first/);
    expect(button(/^delete sheet$/i).disabled).toBe(true);
  });
});

describe('TripActionDialog', () => {
  it.each([
    ['reopen', /^reopen trip$/i, 'reopenTrip'],
    ['delete', /^delete trip$/i, 'deleteTrip'],
  ] as const)('%s sends the trip id and reason to the matching endpoint only', async (kind, name, method) => {
    api.reopenTrip.mockResolvedValue({});
    api.deleteTrip.mockResolvedValue({});
    const onClose = jest.fn();
    wrap(<TripActionDialog action={{ type: kind, trip: trip() }} onClose={onClose} sheetId="sheet-1" />);

    expect(button(name).disabled).toBe(true);
    type('wrong load');
    fireEvent.click(button(name));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(api[method]).toHaveBeenCalledWith('sheet-1', 'load-1', 'wrong load');
    expect(api[method === 'reopenTrip' ? 'deleteTrip' : 'reopenTrip']).not.toHaveBeenCalled();
  });
});

describe('LoadTripsSection undo buttons', () => {
  const noop = jest.fn();
  const section = (o: Partial<React.ComponentProps<typeof LoadTripsSection>> = {}) => {
    const loads = o.loads ?? [trip(), trip({ id: 'load-2', tripNumber: 2 })];
    return (
      <LoadTripsSection
        loads={loads}
        isClosed={false}
        activeTrip={loads.find((l) => !l.endedAt) ?? null}
        hasAnyTrip
        canLoadOut
        canClose
        tripStats={{}}
        canRequestClose={false}
        onNewTrip={noop}
        onReconcile={noop}
        onRequestClose={noop}
        onCheckin={noop}
        isDriver={false}
        canManageEditLocks={false}
        canEditClosedTrip={false}
        onEditTrip={noop}
        onRequestEditTrip={noop}
        requestingTripId={null}
        onUnlockEditTrip={noop}
        unlockingTripId={null}
        canReopenTrip
        canDeleteTrip
        {...o}
      />
    );
  };
  const named = (re: RegExp) => screen.queryAllByRole('button', { name: re }).map((b) => b.getAttribute('aria-label'));

  it('offers reopen on the latest trip only, delete on every trip', () => {
    const onReopenTrip = jest.fn();
    const onDeleteTrip = jest.fn();
    render(section({ onReopenTrip, onDeleteTrip }));

    expect(named(/^reopen trip/i)).toEqual(['Reopen trip 2']);
    expect(named(/^delete trip/i)).toEqual(['Delete trip 1', 'Delete trip 2']);
    fireEvent.click(button(/^reopen trip 2$/i));
    fireEvent.click(button(/^delete trip 1$/i));
    expect(onReopenTrip).toHaveBeenCalledWith(expect.objectContaining({ id: 'load-2' }));
    expect(onDeleteTrip).toHaveBeenCalledWith(expect.objectContaining({ id: 'load-1' }));
  });

  it('offers no reopen while a trip is running', () => {
    render(section({ loads: [trip(), trip({ id: 'load-2', tripNumber: 2, endedAt: null })] }));
    expect(named(/^reopen trip/i)).toEqual([]);
    expect(named(/^delete trip/i)).toHaveLength(2);
  });

  it.each([
    ['the sheet is closed', { isClosed: true }],
    ['the user has neither permission', { canReopenTrip: false, canDeleteTrip: false }],
  ])('shows neither button when %s', (_label, props) => {
    render(section(props));
    expect(named(/^(reopen|delete) trip/i)).toEqual([]);
  });
});
