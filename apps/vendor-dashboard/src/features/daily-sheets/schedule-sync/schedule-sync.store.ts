import { create } from 'zustand';

interface ScheduleSyncPromptState {
  /** Customers whose schedule was just edited; the global host turns this into hints. */
  customerIds: string[] | null;
  /** Sheet whose preview dialog is open (opened from the prompt). */
  reviewSheetId: string | null;
  prompt: (customerIds: string[]) => void;
  review: (sheetId: string | null) => void;
  dismiss: () => void;
}

export const useScheduleSyncStore = create<ScheduleSyncPromptState>()((set) => ({
  customerIds: null,
  reviewSheetId: null,
  prompt: (customerIds) => set({ customerIds: customerIds.length ? customerIds : null }),
  review: (reviewSheetId) => set({ reviewSheetId }),
  dismiss: () => set({ customerIds: null, reviewSheetId: null }),
}));

/** Call after a customer-schedule edit succeeded. Purely advisory — never throws. */
export function offerScheduleSync(customerIds: string[]): void {
  useScheduleSyncStore.getState().prompt(customerIds);
}
