'use client';

import { useEffect } from 'react';
import { parseAsString, useQueryState } from 'nuqs';
import { toast } from 'sonner';
import { Button } from '@water-supply-crm/ui';
import { useAnalyticsGroupOptions } from '../hooks/use-analytics';

/**
 * Group selection for the analytics page, from `?groupId=&subGroupId=`.
 * Everything here stays inert for a vendor without grouping: `available` is false,
 * no param is sent, and a leftover param is removed from the URL.
 */
export function useGroupSelection() {
  const [groupId, setGroupId] = useQueryState('groupId', parseAsString.withDefault(''));
  const [subGroupId, setSubGroupId] = useQueryState('subGroupId', parseAsString.withDefault(''));
  const { data: options, isFetching } = useAnalyticsGroupOptions();

  const groups = options?.groups ?? [];
  const available = !!options?.enabled && groups.length > 0;
  const group = groups.find((g) => g.id === groupId);
  const sub = group?.subGroups.find((s) => s.id === subGroupId);
  const valid =
    (groupId === 'none' || !!group) && (!subGroupId || subGroupId === 'none' || !!sub);

  const clear = () => {
    setGroupId(null);
    setSubGroupId(null);
  };

  useEffect(() => {
    if (!options || isFetching || (!groupId && !subGroupId)) return;
    if (available && valid) return;
    if (available) toast.error('That group was not found. The group filter was cleared.');
    clear();
  }, [options, isFetching, groupId, subGroupId, available, valid]);

  // While options are still loading the URL values are sent as they are (the server
  // decides), so a shared link does not flash company-wide numbers first.
  const params = groupId && (!options || (available && valid)) ? { groupId, subGroupId } : undefined;

  const names = [
    groupId === 'none' ? 'No group' : group?.name,
    subGroupId === 'none' ? 'No sub-group' : sub?.name,
  ].filter(Boolean) as string[];
  const label = params && available ? names.join(' > ') : '';

  return { available, groups, params, label, clear };
}

export function GroupScopeBanner({
  label, profitLoss, empty, onClear,
}: { label: string; profitLoss?: boolean; empty?: boolean; onClear: () => void }) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2 rounded-2xl border border-primary/30 bg-primary/5 px-4 py-3">
      <div className="min-w-0 space-y-1">
        <p className="text-sm font-bold break-words">Showing group: {label}</p>
        <p className="text-xs text-muted-foreground">
          {profitLoss
            ? 'Shared company costs are estimated for the group.'
            : 'Company-wide costs (salaries, fuel, office) are not included in this view.'}{' '}
          Customers are counted under the group they are in today.
        </p>
        {empty && <p className="text-xs font-semibold">No deliveries for this group in the selected period.</p>}
      </div>
      <Button variant="ghost" size="sm" className="self-start shrink-0" onClick={onClear}>
        Clear
      </Button>
    </div>
  );
}

export function HiddenCardsNote() {
  return <p className="text-xs text-muted-foreground text-center">Some company-wide cards are hidden in the group view.</p>;
}
