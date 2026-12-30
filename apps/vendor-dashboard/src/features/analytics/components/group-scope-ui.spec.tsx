import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from 'sonner';
import { analyticsApi } from '../api/analytics.api';
import { useGroupSelection } from './group-scope-ui';
import { FinancialTab } from './financial-tab';

jest.mock('../api/analytics.api', () => ({
  analyticsApi: { getGroupOptions: jest.fn(), getFinancial: jest.fn() },
  profitLossApi: {},
}));
// nuqs is ESM-only for this jest setup: a tiny in-memory stand-in for the URL query string.
const mockUrl = new URLSearchParams();
jest.mock('nuqs', () => {
  const { useSyncExternalStore } = jest.requireActual('react');
  const listeners = new Set<() => void>();
  const subscribe = (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  };
  return {
    parseAsString: { withDefault: () => null },
    useQueryState: (key: string) => [
      useSyncExternalStore(subscribe, () => mockUrl.get(key) ?? ''),
      (v: string | null) => {
        if (v === null) mockUrl.delete(key);
        else mockUrl.set(key, v);
        listeners.forEach((l) => l());
      },
    ],
  };
});
jest.mock('sonner', () => ({ toast: { error: jest.fn() } }));
jest.mock('next-themes', () => ({ useTheme: () => ({ theme: 'light' }) }));
jest.mock('../../authz/hooks/use-can', () => ({ useCan: () => true }));
jest.mock('recharts', () => {
  const Stub = () => null;
  return Object.fromEntries(
    ['ResponsiveContainer', 'AreaChart', 'Area', 'BarChart', 'Bar', 'PieChart', 'Pie', 'Cell', 'XAxis', 'YAxis', 'Tooltip', 'CartesianGrid', 'Legend']
      .map((n) => [n, Stub]),
  );
});

const getOptions = analyticsApi.getGroupOptions as jest.Mock;
const getFinancial = analyticsApi.getFinancial as jest.Mock;
const GROUPS = [{ id: 'g1', name: 'DHA', deletedAt: null, subGroups: [{ id: 's1', name: 'Phase 5', deletedAt: null }] }];

function Probe() {
  const s = useGroupSelection();
  return <pre data-testid="state">{JSON.stringify({ available: s.available, params: s.params ?? null, label: s.label })}</pre>;
}

function mount(ui: React.ReactNode, searchParams = '') {
  [...mockUrl.keys()].forEach((k) => mockUrl.delete(k));
  new URLSearchParams(searchParams).forEach((v, k) => mockUrl.set(k, v));
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
}

const state = () => JSON.parse(screen.getByTestId('state').textContent as string);

describe('useGroupSelection', () => {
  beforeEach(() => jest.clearAllMocks());

  it.each([
    ['grouping off', { enabled: false, groups: [] }],
    ['grouping on, no group created', { enabled: true, groups: [] }],
  ])('%s: no filter, no params, leftover URL param removed silently', async (_l, data) => {
    getOptions.mockResolvedValue({ data });
    mount(<Probe />, 'groupId=g1&subGroupId=s1&from=2026-12-01');
    await waitFor(() => expect(state()).toEqual({ available: false, params: null, label: '' }));
    await waitFor(() => expect([...mockUrl.keys()]).toEqual(['from']));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('keeps a valid selection and labels it', async () => {
    getOptions.mockResolvedValue({ data: { enabled: true, groups: GROUPS } });
    mount(<Probe />, 'groupId=g1&subGroupId=s1');
    await waitFor(() => expect(state()).toEqual({ available: true, params: { groupId: 'g1', subGroupId: 's1' }, label: 'DHA > Phase 5' }));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('clears an unknown group with an error toast', async () => {
    getOptions.mockResolvedValue({ data: { enabled: true, groups: GROUPS } });
    mount(<Probe />, 'groupId=other-vendor');
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() => expect(state().params).toBeNull());
  });
});

describe('FinancialTab', () => {
  const base = {
    revenue: { total: 1000, byDay: [] },
    cashByVan: [],
    deposits: null,
    cogs: { total: 100, coverage: 100, isPartial: false },
    capCogs: { total: 0, coverage: 100, isPartial: false },
    grossProfit: 900,
    grossProfitAfterCaps: 900,
  };

  it('group view hides company-wide cards instead of showing 0', async () => {
    getFinancial.mockResolvedValue({ data: { ...base, scoped: true, expenses: null, profit: null, officeCash: null, plantBalance: null } });
    mount(<FinancialTab from="" to="" group={{ groupId: 'g1' }} />);
    await screen.findByText('Direct Profit');
    for (const text of ['Total Expenses', 'Payroll Cost', 'Net Profit (after payroll)', 'Gross Profit', 'Office Cash Available', 'Discrepancy Write-offs', 'Expenses by Category', 'Revenue by Route', /Plant Cost/]) {
      expect(screen.queryByText(text)).toBeNull();
    }
    screen.getByText('Some company-wide cards are hidden in the group view.');
  });

  it('without a group the same cards are all there and nothing group-related shows', async () => {
    getFinancial.mockResolvedValue({ data: { ...base, expenses: { total: 1, byCategory: [], byDay: [] }, profit: { total: 1, byDay: [] } } });
    mount(<FinancialTab from="" to="" />);
    for (const text of ['Total Expenses', 'Payroll Cost', 'Net Profit (after payroll)', 'Gross Profit', 'Office Cash Available', 'Discrepancy Write-offs', 'Expenses by Category', 'Revenue by Route']) {
      expect(await screen.findByText(text)).toBeTruthy();
    }
    expect(screen.queryByText('Direct Profit')).toBeNull();
    expect(screen.queryByText(/hidden in the group view/)).toBeNull();
  });
});
