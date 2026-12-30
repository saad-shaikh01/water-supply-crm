'use client';

import { Fragment, useState } from 'react';
import { parseAsString, useQueryState } from 'nuqs';
import {
  Button, Card, CardContent, CardHeader, CardTitle, Skeleton,
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
  cn,
} from '@water-supply-crm/ui';
import { ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react';
import { GroupFilters } from '../../customer-groups/components/group-filters';
import { useProfitLossByGroup, type GroupPlFigures, type GroupPlSegment, type ProfitLossByGroup } from '../hooks/use-analytics';
import { PaymentsSheet, ProfitLossTab, currentMonth, monthLabel, rs, shift } from './profit-loss-tab';
import type { useGroupSelection } from './group-scope-ui';

type Selection = ReturnType<typeof useGroupSelection>;

/** Same URL param the company P&L tab uses, so both show the same month. */
function usePlMonth() {
  const thisMonth = currentMonth();
  const [param, setParam] = useQueryState('plMonth', parseAsString.withDefault(''));
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(param) && param <= thisMonth ? param : thisMonth;
  const setMonth = (next: string) => setParam(next === thisMonth ? null : next);
  return { month, thisMonth, setMonth };
}

/**
 * Profit & Loss tab. With no group selected the company tab renders untouched (plus a
 * comparison table for grouping vendors); with a group selected, that group's view.
 */
export function ProfitLossWithGroups({ selection }: { selection: Selection }) {
  return (
    <div className="space-y-6">
      {selection.available && (
        <div className="flex flex-col sm:flex-row gap-2 sm:gap-3">
          <GroupFilters allowNoSubGroup options={selection.groups} itemClassName="sm:w-56 min-w-0" />
        </div>
      )}
      {selection.params ? (
        <GroupView groupId={selection.params.groupId} subGroupId={selection.params.subGroupId} label={selection.label} />
      ) : (
        <>
          <ProfitLossTab />
          {selection.available && <Comparison />}
        </>
      )}
    </div>
  );
}

function pick(data: ProfitLossByGroup, groupId: string, subGroupId?: string): GroupPlFigures | undefined {
  const group = data.segments?.find((s) => s.id === groupId);
  return subGroupId ? group?.subSegments.find((s) => s.id === subGroupId) : group;
}

function GroupView({ groupId, subGroupId, label }: { groupId: string; subGroupId?: string; label: string }) {
  const { month, thisMonth, setMonth } = usePlMonth();
  const { data, isLoading, isError } = useProfitLossByGroup(month);
  const [paymentsKind, setPaymentsKind] = useState<string | null>(null);
  const figures = data?.enabled ? pick(data, groupId, subGroupId) : undefined;
  const coverage = figures?.costCoverage;

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <Button variant="outline" size="icon" onClick={() => setMonth(shift(month, -1))} aria-label="Previous month">
          <ChevronLeft className="h-4 w-4" />
        </Button>
        <div className="flex-1 sm:flex-none sm:min-w-44 text-center font-bold">{monthLabel(month)}</div>
        <Button variant="outline" size="icon" disabled={month >= thisMonth} onClick={() => setMonth(shift(month, 1))} aria-label="Next month">
          <ChevronRight className="h-4 w-4" />
        </Button>
      </div>

      {isLoading && <Skeleton className="h-72 rounded-[2rem]" />}
      {isError && <p className="text-destructive text-sm">Could not load Profit &amp; Loss. Please try again.</p>}
      {data?.enabled && !figures && (
        <p className="text-sm text-muted-foreground">No data for this group in {monthLabel(month)}.</p>
      )}

      {figures && (
        <>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <Tile label="Sale" value={rs(figures.sale)} />
            <Tile label="Bottles sold" value={figures.bottles.toLocaleString('en')} />
            <button type="button" className="text-left" onClick={() => setPaymentsKind('ALL')}>
              <Tile label="Received" value={rs(figures.received)} hint="View payments" />
            </button>
            <Tile label="Direct profit" value={rs(figures.directProfit)} hint="Sale − plant & caps cost" />
          </div>

          {coverage != null && coverage < 100 && (
            <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
              {coverage === 0
                ? 'No product cost is recorded for these bottles, so profit cannot be shown. Add a product cost.'
                : `Product cost is known for ${coverage}% of bottles, so the profit below is overstated.`}
            </p>
          )}

          <Card className="bg-card/40 backdrop-blur-xl border-white/10 rounded-[2rem]">
            <CardContent className="pt-6 space-y-2 text-sm">
              <Line label="Sale" value={rs(figures.sale)} />
              <Line label="− Plant and caps cost" value={rs(figures.directCost)} />
              <Line label="= Direct profit" value={rs(figures.directProfit)} strong />
              <Line
                label={`− Shared expenses${figures.sharePercent == null ? '' : ` (${figures.sharePercent}% share)`}`}
                value={rs(figures.sharedExpense)}
                estimated
              />
              <Line label="= Estimated net profit" value={rs(figures.estimatedNet)} strong estimated />
              <p className="text-xs text-muted-foreground pt-2">
                Estimated: the company&apos;s shared expenses (salaries, fuel, office and so on, as paid in this month)
                are split by bottles sold. The real cost of serving this group can differ.
              </p>
            </CardContent>
          </Card>
        </>
      )}

      <PaymentsSheet
        key={`${month}:${groupId}:${subGroupId ?? ''}:${paymentsKind ?? ''}`}
        month={month}
        kind={paymentsKind}
        group={{ groupId, subGroupId }}
        groupName={label}
        onClose={() => setPaymentsKind(null)}
      />
    </div>
  );
}

function Tile({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <Card className="bg-card/40 backdrop-blur-xl border-white/10 rounded-[2rem] h-full">
      <CardContent className="pt-6">
        <p className="text-xs text-muted-foreground uppercase tracking-widest font-bold">{label}</p>
        <p className="text-lg sm:text-xl font-bold mt-0.5 break-words">{value}</p>
        {hint && <p className="text-[11px] text-muted-foreground mt-0.5">{hint}</p>}
      </CardContent>
    </Card>
  );
}

function Line({ label, value, strong, estimated }: { label: string; value: string; strong?: boolean; estimated?: boolean }) {
  return (
    <div className={cn('flex items-center justify-between gap-3', strong && 'font-bold border-t border-border/50 pt-2')}>
      <span className="min-w-0">
        {label}
        {estimated && (
          <span className="ml-2 rounded-full bg-amber-500/20 px-2 py-0.5 text-[10px] font-bold text-amber-600 dark:text-amber-400">
            Estimated
          </span>
        )}
      </span>
      <span className="font-mono shrink-0">{value}</span>
    </div>
  );
}

function Comparison() {
  const { month } = usePlMonth();
  const { data, isLoading, isError } = useProfitLossByGroup(month);
  const [open, setOpen] = useState<string[]>([]);
  const [, setGroupId] = useQueryState('groupId', parseAsString.withDefault(''));
  const [, setSubGroupId] = useQueryState('subGroupId', parseAsString.withDefault(''));
  const select = (groupId: string, subGroupId?: string) => {
    setSubGroupId(subGroupId ?? null);
    setGroupId(groupId);
  };

  if (isLoading) return <Skeleton className="h-64 rounded-[2rem]" />;
  if (isError) return <p className="text-destructive text-sm">Could not load the group comparison.</p>;
  if (!data?.enabled || !data.segments || !data.total || !data.company) return null;

  const cells = (f: GroupPlFigures) => (
    <>
      <TableCell className="text-right font-mono">{f.customers}</TableCell>
      <TableCell className="text-right font-mono">{f.bottles.toLocaleString('en')}</TableCell>
      <TableCell className="text-right font-mono">{rs(f.sale)}</TableCell>
      <TableCell className="text-right font-mono">{rs(f.received)}</TableCell>
      <TableCell className="text-right font-mono">{rs(f.directProfit)}</TableCell>
      <TableCell className="text-right font-mono">{f.sharePercent == null ? '—' : `${f.sharePercent}%`}</TableCell>
      <TableCell className="text-right font-mono">{rs(f.estimatedNet)}</TableCell>
    </>
  );
  const name = (s: GroupPlSegment | (GroupPlFigures & { name: string; deleted: boolean })) =>
    `${s.name}${s.deleted ? ' (deleted)' : ''}`;

  return (
    <Card className="bg-card/40 backdrop-blur-xl border-white/10 rounded-[2rem]">
      <CardHeader>
        <CardTitle className="text-sm font-bold uppercase tracking-widest text-muted-foreground">
          Group comparison — {monthLabel(month)}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Group</TableHead>
                <TableHead className="text-right">Customers</TableHead>
                <TableHead className="text-right">Bottles</TableHead>
                <TableHead className="text-right">Sale</TableHead>
                <TableHead className="text-right">Received</TableHead>
                <TableHead className="text-right">Direct profit</TableHead>
                <TableHead className="text-right">Share</TableHead>
                <TableHead className="text-right">Est. net</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.segments.map((s) => (
                <Fragment key={s.id}>
                  <TableRow>
                    <TableCell className="whitespace-nowrap font-semibold">
                      {s.subSegments.length > 0 && (
                        <button
                          type="button"
                          className="mr-1 align-middle"
                          aria-label={`Sub-groups of ${s.name}`}
                          aria-expanded={open.includes(s.id)}
                          onClick={() => setOpen((o) => (o.includes(s.id) ? o.filter((id) => id !== s.id) : [...o, s.id]))}
                        >
                          {open.includes(s.id) ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                        </button>
                      )}
                      <button type="button" className="hover:underline" onClick={() => select(s.id)}>{name(s)}</button>
                    </TableCell>
                    {cells(s)}
                  </TableRow>
                  {open.includes(s.id) &&
                    s.subSegments.map((sub) => (
                      <TableRow key={sub.id} className="text-muted-foreground">
                        <TableCell className="whitespace-nowrap pl-10">
                          <button type="button" className="hover:underline" onClick={() => select(s.id, sub.id)}>{name(sub)}</button>
                        </TableCell>
                        {cells(sub)}
                      </TableRow>
                    ))}
                </Fragment>
              ))}
              <TableRow className="font-bold border-t-2">
                <TableCell>Total</TableCell>
                {cells(data.total)}
              </TableRow>
            </TableBody>
          </Table>
        </div>
        <p className="text-xs text-muted-foreground">
          Customers are counted under the group they are in today. Estimated net splits shared expenses of{' '}
          {rs(data.company.sharedExpenses)} by bottles. Plant and caps: {rs(data.company.plantCapsPaid)} was paid this
          month, while the bottles delivered cost {rs(data.company.plantCapsCost)}, so this total can differ from the
          company profit above.
        </p>
      </CardContent>
    </Card>
  );
}
