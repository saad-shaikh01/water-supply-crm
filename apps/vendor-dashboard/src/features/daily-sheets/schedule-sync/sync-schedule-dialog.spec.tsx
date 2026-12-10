import { fireEvent, render, screen } from '@testing-library/react';
import { SyncScheduleDialog } from './sync-schedule-dialog';
import { ScheduleSyncBanner } from './schedule-sync-banner';

/** Dialog + banner behaviour with the data hooks stubbed (server logic is covered backend-side). */
const mockApply = jest.fn();
let mockPlan: unknown;
jest.mock('./use-schedule-sync', () => ({
  useScheduleSyncPreview: () => ({ data: mockPlan, isLoading: false, isError: false, refetch: jest.fn() }),
  useApplyScheduleSync: () => ({ mutate: mockApply, isPending: false }),
}));

const plan = (over: Record<string, unknown> = {}) => ({
  sheetId: 's1', date: '2026-12-11T00:00:00.000Z', vanId: 'v1', vanPlate: 'ABC-1',
  eligible: true, ineligibleReason: null, planHash: 'hash123',
  add: [{ customerId: 'c1', customerName: 'Ali', customerCode: 'C1', routeSequence: 1 }],
  move: [{ customerId: 'c2', customerName: 'Bilal', customerCode: 'C2', itemId: 'i2', fromSheetId: 'sx', fromVanPlate: 'OLD-9' }],
  remove: [{ customerId: 'c3', customerName: 'Chand', customerCode: 'C3', itemId: 'i3' }],
  skipped: [{ customerId: 'c4', customerName: 'Danish', code: 'DONE_ON_OTHER_SHEET', detail: 'Already has a COMPLETED stop today on van X' }],
  kept: [{ customerId: 'c5', customerName: 'Essa', itemId: 'i5', code: 'NOT_PENDING' }],
  hasChanges: true,
  ...over,
});

beforeEach(() => { mockApply.mockReset(); });

describe('SyncScheduleDialog', () => {
  it('lists add / move / remove and the left-as-is notes, all ticked by default', () => {
    mockPlan = plan();
    render(<SyncScheduleDialog open onClose={jest.fn()} sheetId="s1" />);
    expect(screen.getByText('Ali')).toBeTruthy();
    expect(screen.getByText('Bilal')).toBeTruthy();
    expect(screen.getByText('Chand')).toBeTruthy();
    expect(screen.getByTestId('sync-left-as-is').textContent).toContain('Danish');
    expect(screen.getByTestId('sync-left-as-is').textContent).toContain('Essa');
    expect(screen.getByTestId('sync-apply').textContent).toContain('Apply 3 changes');
  });

  it('un-ticking a row excludes that customer from the apply call', () => {
    mockPlan = plan();
    render(<SyncScheduleDialog open onClose={jest.fn()} sheetId="s1" />);
    fireEvent.click(screen.getByTestId('sync-remove-c3'));
    expect(screen.getByTestId('sync-apply').textContent).toContain('Apply 2 changes');
    fireEvent.click(screen.getByTestId('sync-apply'));
    expect(mockApply).toHaveBeenCalledWith(
      { planHash: 'hash123', excludeCustomerIds: ['c3'] },
      expect.any(Object),
    );
  });

  it('disables apply when everything is un-ticked', () => {
    mockPlan = plan();
    render(<SyncScheduleDialog open onClose={jest.fn()} sheetId="s1" />);
    ['sync-add-c1', 'sync-move-c2', 'sync-remove-c3'].forEach((id) => fireEvent.click(screen.getByTestId(id)));
    expect((screen.getByTestId('sync-apply') as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the reason and no apply button for an ineligible sheet', () => {
    mockPlan = plan({ eligible: false, ineligibleReason: 'This sheet is closed', hasChanges: false, add: [], move: [], remove: [] });
    render(<SyncScheduleDialog open onClose={jest.fn()} sheetId="s1" />);
    expect(screen.getByTestId('sync-ineligible').textContent).toContain('closed');
    expect(screen.queryByTestId('sync-apply')).toBeNull();
  });

  it('says so and offers no apply when already in sync', () => {
    mockPlan = plan({ hasChanges: false, add: [], move: [], remove: [], skipped: [], kept: [] });
    render(<SyncScheduleDialog open onClose={jest.fn()} sheetId="s1" />);
    expect(screen.getByTestId('sync-uptodate')).toBeTruthy();
    expect(screen.queryByTestId('sync-apply')).toBeNull();
  });
});

describe('ScheduleSyncBanner', () => {
  it('renders nothing when in sync, ineligible, or disabled', () => {
    for (const p of [plan({ hasChanges: false }), plan({ eligible: false }), undefined]) {
      mockPlan = p;
      const { container, unmount } = render(<ScheduleSyncBanner sheetId="s1" enabled />);
      expect(container.innerHTML).toBe('');
      unmount();
    }
    mockPlan = plan();
    const { container } = render(<ScheduleSyncBanner sheetId="s1" enabled={false} />);
    expect(container.innerHTML).toBe('');
  });

  it('summarises the pending changes when out of sync', () => {
    mockPlan = plan();
    render(<ScheduleSyncBanner sheetId="s1" enabled />);
    expect(screen.getByTestId('schedule-sync-banner').textContent).toContain('1 to add · 1 to move in · 1 to remove');
  });
});
