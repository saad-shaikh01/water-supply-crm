import { Suspense } from 'react';
import { NuqsAdapter } from 'nuqs/adapters/next/app';
import { Sidebar } from '../../components/layout/sidebar';
import { Header } from '../../components/layout/header';
import { ImpersonationBanner } from '../../components/layout/impersonation-banner';
import { DriverMobileNav } from '../../components/layout/driver-mobile-nav';
import { RouteGuard } from '../../components/authz/route-guard';
import { LockOverrideProvider } from '../../features/van-cash-ledger/lock-override/lock-override-provider';
import { ScheduleSyncPromptHost } from '../../features/daily-sheets/schedule-sync/schedule-sync-prompt-host';
import { ReceiptPrintDialog } from '../../features/receipt-printing/components/receipt-print-dialog';

export default function DashboardLayout({ children }: { children: React.ReactNode }) {
  return (
    <NuqsAdapter>
      <div className="flex h-screen flex-col bg-background overflow-hidden selection:bg-primary selection:text-white">
      <ImpersonationBanner />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        {/* Desktop Sidebar */}
        <Sidebar className="hidden md:flex w-72 flex-col shrink-0" />
        
        <div className="flex-1 flex flex-col min-w-0">
          <Header />
          <main className="flex-1 overflow-y-auto overflow-x-hidden relative scroll-smooth">
            <div className="max-w-7xl mx-auto p-4 md:p-8 pb-24 md:pb-8 relative z-10 h-full">
              {/* `h-full` gives pages a real, definite height to size against
                  (main is a flex item with a computed height, so this resolves
                  to exactly main's content box). Pages taller than this still
                  overflow visibly and main still scrolls as before — this only
                  matters for pages that opt into an internal `h-full` layout
                  (e.g. Communications), letting them size off real ancestor
                  height instead of hardcoded vh/dvh pixel-offset guesses. */}
              <Suspense fallback={
                <div className="h-[60vh] flex flex-col items-center justify-center space-y-4 animate-in fade-in duration-500">
                  <div className="h-12 w-12 rounded-full border-4 border-primary/20 border-t-primary animate-spin" />
                  <p className="text-sm font-bold text-muted-foreground animate-pulse">Loading Dashboard...</p>
                </div>
              }>
                <RouteGuard>{children}</RouteGuard>
              </Suspense>
            </div>
          </main>
          <DriverMobileNav />
        </div>
      </div>
      </div>
      {/* Accounting-period override: one interceptor + dialog for every dashboard page. */}
      <LockOverrideProvider />
      {/* Thermal receipt printing: one dialog for every delivery-recording flow. */}
      <ReceiptPrintDialog />
      {/* After a customer schedule edit: offer to sync today's open sheets (advisory). */}
      <ScheduleSyncPromptHost />
    </NuqsAdapter>
  );
}
