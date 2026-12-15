import { BadRequestException } from '@nestjs/common';
import { LedgerService } from './ledger.service';

/**
 * Income tax withheld by a customer: it settles the balance next to the cash,
 * as its own TAX_DEDUCTION row. Runs against a small in-memory ledger so the
 * assertions are about resulting balances, not about which calls were made.
 */
function makeLedger(opts: { balance: number; deductsIncomeTax?: boolean }) {
  const customer = {
    id: 'c1',
    vendorId: 'v1',
    name: 'Office',
    deductsIncomeTax: opts.deductsIncomeTax ?? true,
    financialBalance: opts.balance,
  };
  let rows: any[] = [];
  let seq = 0;
  const matches = (row: any, where: any) => Object.entries(where).every(([k, v]) => row[k] === v);

  const tx: any = {
    customer: {
      findFirst: async () => customer,
      update: async ({ data }: any) => {
        const change = data.financialBalance;
        customer.financialBalance += (change.increment ?? 0) - (change.decrement ?? 0);
        return customer;
      },
    },
    bottleWallet: {
      findUnique: async () => ({ balance: 100 }),
      update: async () => undefined,
    },
    transaction: {
      create: async ({ data }: any) => {
        const row = { id: `t${++seq}`, ...data };
        rows.push(row);
        return { ...row, customer };
      },
      findFirst: async ({ where }: any) => rows.find((r) => matches(r, where)) ?? null,
      deleteMany: async ({ where }: any) => {
        rows = rows.filter((r) => !matches(r, where));
      },
    },
  };
  const prisma: any = { ...tx, $transaction: async (fn: any) => fn(tx) };
  const cache: any = new Proxy({}, { get: () => jest.fn() });
  const service = new LedgerService(prisma, cache, {} as any, {} as any);

  return {
    service,
    tx,
    balance: () => customer.financialBalance,
    ofType: (type: string) => rows.filter((r) => r.type === type),
  };
}

const delivery = (over: Record<string, unknown> = {}) => ({
  vendorId: 'v1',
  customerId: 'c1',
  productId: 'p1',
  dailySheetId: 's1',
  dailySheetItemId: 'i1',
  filledDropped: 10,
  emptyReceived: 0,
  cashCollected: 800,
  pricePerBottle: 100,
  ...over,
});

describe('LedgerService — income tax deducted', () => {
  it('recordPayment: cash and tax both reduce the balance; only cash is a PAYMENT', async () => {
    const l = makeLedger({ balance: 12000 });
    await l.service.recordPayment('v1', { customerId: 'c1', amount: 8000, taxDeducted: 2000 });

    expect(l.balance()).toBe(2000);
    expect(l.ofType('PAYMENT').map((r) => r.amount)).toEqual([-8000]);
    const [tax] = l.ofType('TAX_DEDUCTION');
    expect(tax.amount).toBe(-2000);
    expect(tax.taxForTransactionId).toBe(l.ofType('PAYMENT')[0].id);
  });

  it('recordPayment: refused for a customer without the toggle, nothing posted', async () => {
    const l = makeLedger({ balance: 12000, deductsIncomeTax: false });
    await expect(
      l.service.recordPayment('v1', { customerId: 'c1', amount: 8000, taxDeducted: 2000 }),
    ).rejects.toThrow(BadRequestException);
    expect(l.balance()).toBe(12000);
    expect(l.ofType('PAYMENT')).toHaveLength(0);
  });

  it('delivery: posts the tax row and counts it against the balance', async () => {
    const l = makeLedger({ balance: 0 });
    await l.service.recordDelivery(delivery({ taxDeducted: 200 }), l.tx);

    expect(l.balance()).toBe(0); // 1000 billed − 800 cash − 200 tax
    expect(l.ofType('TAX_DEDUCTION')).toHaveLength(1);
  });

  it('re-post without taxDeducted keeps the recorded tax (repricing, bulk import)', async () => {
    const l = makeLedger({ balance: 0 });
    await l.service.recordDelivery(delivery({ taxDeducted: 200 }), l.tx);
    await l.service.recordDelivery(delivery({ pricePerBottle: 120 }), l.tx);

    expect(l.balance()).toBe(200); // 1200 − 800 − 200
    expect(l.ofType('TAX_DEDUCTION').map((r) => r.amount)).toEqual([-200]);
  });

  it('re-post with 0 removes the tax (void, reset)', async () => {
    const l = makeLedger({ balance: 500 });
    await l.service.recordDelivery(delivery({ taxDeducted: 200 }), l.tx);
    await l.service.recordDelivery(delivery({ filledDropped: 0, cashCollected: 0, taxDeducted: 0 }), l.tx);

    expect(l.balance()).toBe(500);
    expect(l.ofType('TAX_DEDUCTION')).toHaveLength(0);
  });
});
