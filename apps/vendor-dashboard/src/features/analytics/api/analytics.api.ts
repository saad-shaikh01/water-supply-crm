import { apiClient } from '@water-supply-crm/data-access';

/** Group filter, sent only when a group is selected. */
export interface GroupParams {
  groupId: string;
  subGroupId?: string;
}

export interface AnalyticsGroupOptions {
  enabled: boolean;
  groups: Array<{
    id: string;
    name: string;
    deletedAt: string | null;
    subGroups: Array<{ id: string; name: string; deletedAt: string | null }>;
  }>;
}

const rangeParams = (from: string, to: string, vanId?: string, group?: GroupParams) => ({
  from: from || undefined,
  to: to || undefined,
  vanId: vanId || undefined,
  groupId: group?.groupId || undefined,
  subGroupId: group?.subGroupId || undefined,
});

export const analyticsApi = {
  getGroupOptions: () => apiClient.get<AnalyticsGroupOptions>('/analytics/group-options'),
  getFinancial: (from: string, to: string, vanId?: string, group?: GroupParams) =>
    apiClient.get('/analytics/financial', { params: rangeParams(from, to, vanId, group) }),
  getDeliveries: (from: string, to: string, vanId?: string, group?: GroupParams) =>
    apiClient.get('/analytics/deliveries', { params: rangeParams(from, to, vanId, group) }),
  getCustomers: (from: string, to: string, vanId?: string, group?: GroupParams) =>
    apiClient.get('/analytics/customers', { params: rangeParams(from, to, vanId, group) }),
  getStaff: (from: string, to: string, vanId?: string, group?: GroupParams) =>
    apiClient.get('/analytics/staff', { params: rangeParams(from, to, vanId, group) }),
  getOperations: (from: string, to: string, vanId?: string, group?: GroupParams) =>
    apiClient.get('/analytics/operations', { params: rangeParams(from, to, vanId, group) }),
};

export const profitLossApi = {
  get: (month: string, adjust?: string, basis?: string, whatIf?: { plantRate?: number; capsRate?: number; basis?: string }) =>
    apiClient.get('/analytics/profit-loss', {
      params: {
        month,
        adjust: adjust || undefined,
        basis: basis || undefined,
        plantRate: whatIf?.plantRate || undefined,
        capsRate: whatIf?.capsRate || undefined,
        whatIfBasis: whatIf?.basis || undefined,
      },
    }),
  getDetails: (month: string, category: string, page: number) =>
    apiClient.get('/analytics/profit-loss/details', { params: { month, category, page, limit: 20 } }),
  getPayments: (month: string, kind: string, page: number, group?: GroupParams) =>
    apiClient.get('/analytics/profit-loss/payments', {
      params: { month, kind, page, limit: 20, groupId: group?.groupId || undefined, subGroupId: group?.subGroupId || undefined },
    }),
  getByGroup: (month: string) => apiClient.get('/analytics/profit-loss/by-group', { params: { month } }),
};
