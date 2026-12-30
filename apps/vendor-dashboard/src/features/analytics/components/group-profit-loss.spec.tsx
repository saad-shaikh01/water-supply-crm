import { fireEvent, render, screen } from '@testing-library/react';
import { ProfitLossWithGroups } from './group-profit-loss';
import { useProfitLossByGroup } from '../hooks/use-analytics';

const mockUrl = new Map<string, string>();
jest.mock('nuqs', () => ({
  parseAsString: { withDefault: () => null },
  useQueryState: (key: string) => [
    mockUrl.get(key) ?? '',
    (v: string | null) => (v === null ? mockUrl.delete(key) : mockUrl.set(key, v)),
  ],
}));
jest.mock('../hooks/use-analytics', () => ({ useProfitLossByGroup: jest.fn() }));
// The company tab and the filter have their own behaviour; only their presence matters here.
jest.mock('./profit-loss-tab', () => ({
  ProfitLossTab: () => <div>company P&L</div>,
  PaymentsSheet: () => null,
  currentMonth: () => '2026-12',
  shift: () => '2026-11',
  monthLabel: (m: string) => m,
  rs: (n: number | null | undefined) => (n == null ? '—' : `Rs ${n}`),
}));
jest.mock('../../customer-groups/components/group-filters', () => ({ GroupFilters: () => <div>group filter</div> }));

const figures = {
  customers: 2, bottles: 30, sale: 3000, received: 1500, directCost: 1200, costCoverage: 100,
  directProfit: 1800, sharePercent: 30, sharedExpense: 600, estimatedNet: 1200,
};
const data = {
  enabled: true,
  segments: [{ id: 'g1', name: 'DHA', deleted: false, ...figures, subSegments: [{ id: 's1', name: 'Phase 5', deleted: false, ...figures }] }],
  total: figures,
  company: { sharedExpenses: 2000, plantCapsPaid: 3000, plantCapsCost: 4000 },
};
const selection = (over: object) => ({ available: true, groups: [], params: undefined, label: '', clear: jest.fn(), ...over });

describe('ProfitLossWithGroups', () => {
  beforeEach(() => {
    mockUrl.clear();
    (useProfitLossByGroup as jest.Mock).mockReset().mockReturnValue({ data, isLoading: false, isError: false });
  });

  it('vendor without grouping sees only the company tab and nothing group-related is fetched', () => {
    render(<ProfitLossWithGroups selection={selection({ available: false })} />);
    screen.getByText('company P&L');
    expect(screen.queryByText('group filter')).toBeNull();
    expect(screen.queryByText(/Group comparison/)).toBeNull();
    expect(useProfitLossByGroup).not.toHaveBeenCalled();
  });

  it('All Groups: company tab plus a comparison whose rows expand and select', () => {
    render(<ProfitLossWithGroups selection={selection({})} />);
    screen.getByText('company P&L');
    screen.getByText(/Group comparison/);
    fireEvent.click(screen.getByLabelText('Sub-groups of DHA'));
    fireEvent.click(screen.getByText('Phase 5'));
    expect(Object.fromEntries(mockUrl)).toEqual({ groupId: 'g1', subGroupId: 's1' });
  });

  it('a selected group shows its own figures, marked as estimated, without the company tab', () => {
    render(<ProfitLossWithGroups selection={selection({ params: { groupId: 'g1' }, label: 'DHA' })} />);
    expect(screen.queryByText('company P&L')).toBeNull();
    screen.getByText('= Estimated net profit');
    expect(screen.getAllByText('Rs 1200')).toHaveLength(2); // direct cost and estimated net
    expect(screen.getAllByText('Estimated')).toHaveLength(2);
  });
});
