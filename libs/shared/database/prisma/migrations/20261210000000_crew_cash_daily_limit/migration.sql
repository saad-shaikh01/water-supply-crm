-- Optional per-employee-per-day crew cash cap (whole rupees). NULL = off.
ALTER TABLE "PayrollVendorConfig" ADD COLUMN "crewCashDailyLimit" INTEGER;
