-- Income tax withheld by selected customers from their bill.
ALTER TYPE "TransactionType" ADD VALUE IF NOT EXISTS 'TAX_DEDUCTION';

ALTER TABLE "Customer" ADD COLUMN "deductsIncomeTax" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "DailySheetItem" ADD COLUMN "taxDeducted" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "Transaction" ADD COLUMN "taxForTransactionId" TEXT;

CREATE UNIQUE INDEX "Transaction_taxForTransactionId_key" ON "Transaction"("taxForTransactionId");

ALTER TABLE "Transaction" ADD CONSTRAINT "Transaction_taxForTransactionId_fkey"
  FOREIGN KEY ("taxForTransactionId") REFERENCES "Transaction"("id") ON DELETE CASCADE ON UPDATE CASCADE;
