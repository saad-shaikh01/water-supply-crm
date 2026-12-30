import { BadRequestException } from '@nestjs/common';
import type { PrismaService } from '@water-supply-crm/database';

/** Literal sent by the UI for "No group" / "No sub-group". */
const NONE = 'none';

export interface GroupScope {
  /** Merged into a Customer `where`. */
  customerWhere: { groupId?: string | null; subGroupId?: string | null };
  /** Appended to the analytics cache key, only for scoped reads. */
  cacheKey: string;
}

/**
 * The ONLY place a group scope is built (docs/features/group-wise-analytics.md §2/§4.1).
 * `null` means "not scoped": callers must then add nothing to any `where` or cache key,
 * so vendors without grouping get exactly the queries they had before.
 *
 * `null` when: no params, grouping off, or the vendor has never created a group.
 * Deleted groups are accepted so history can still be filtered.
 */
export async function resolveGroupScope(
  prisma: PrismaService,
  vendorId: string,
  groupId?: string,
  subGroupId?: string,
): Promise<GroupScope | null> {
  if (!groupId && !subGroupId) return null;

  const vendor = await prisma.vendor.findUnique({
    where: { id: vendorId },
    select: { customerGroupingEnabled: true },
  });
  if (!vendor?.customerGroupingEnabled) return null;
  if ((await prisma.customerGroup.count({ where: { vendorId, parentId: null } })) === 0) return null;

  if (!groupId) throw new BadRequestException('A sub-group requires a group');

  if (groupId !== NONE) {
    const group = await prisma.customerGroup.findFirst({
      where: { id: groupId, vendorId, parentId: null },
      select: { id: true },
    });
    if (!group) throw new BadRequestException('Group not found');
  }
  if (subGroupId && subGroupId !== NONE) {
    const sub =
      groupId === NONE
        ? null
        : await prisma.customerGroup.findFirst({
            where: { id: subGroupId, vendorId, parentId: groupId },
            select: { id: true },
          });
    if (!sub) throw new BadRequestException('Sub-group not found under the selected group');
  }

  return {
    customerWhere: {
      groupId: groupId === NONE ? null : groupId,
      ...(subGroupId && { subGroupId: subGroupId === NONE ? null : subGroupId }),
    },
    cacheKey: `:g:${groupId}:${subGroupId ?? ''}`,
  };
}

/** Filter options for the analytics page. Separate from /customer-groups, which needs customers:view. */
export async function getGroupOptions(prisma: PrismaService, vendorId: string) {
  const vendor = await prisma.vendor.findUnique({
    where: { id: vendorId },
    select: { customerGroupingEnabled: true },
  });
  if (!vendor?.customerGroupingEnabled) return { enabled: false, groups: [] };

  const groups = await prisma.customerGroup.findMany({
    where: { vendorId, parentId: null },
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      deletedAt: true,
      children: { orderBy: { name: 'asc' }, select: { id: true, name: true, deletedAt: true } },
    },
  });
  return {
    enabled: true,
    groups: groups.map(({ children, ...g }) => ({ ...g, subGroups: children })),
  };
}
