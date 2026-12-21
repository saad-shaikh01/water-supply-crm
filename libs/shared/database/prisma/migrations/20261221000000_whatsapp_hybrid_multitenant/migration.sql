-- WhatsApp hybrid multi-tenant (additive only: nullable columns, one enum, one index, a back-fill. No drops.)

-- Per-vendor template suffix (several vendors may share one account / WABA)
ALTER TABLE "Vendor" ADD COLUMN "whatsappTemplateSuffix" TEXT;

-- How an account was connected
CREATE TYPE "WhatsAppConnectionMethod" AS ENUM ('MANUAL', 'EMBEDDED_SIGNUP');
ALTER TABLE "WhatsAppAccount" ADD COLUMN "connectionMethod" "WhatsAppConnectionMethod" NOT NULL DEFAULT 'MANUAL';

-- Which sender carried each notification (no FKs: the log outlives accounts)
ALTER TABLE "NotificationLog" ADD COLUMN "accountId" TEXT;
ALTER TABLE "NotificationLog" ADD COLUMN "phoneNumberId" TEXT;
CREATE INDEX "NotificationLog_phoneNumberId_idx" ON "NotificationLog"("phoneNumberId");

-- Back-fill: every vendor linked to an account inherits that account's current suffix, so template names
-- do not change for anyone. (Vendors sharing one account all get the same value here; the owner then gives
-- each shared vendor its own suffix -- see scripts/whatsapp-shared-suffix-report.ts.)
UPDATE "Vendor" v
SET "whatsappTemplateSuffix" = a."templateSuffix"
FROM "WhatsAppAccount" a
WHERE v."whatsappAccountId" = a."id"
  AND a."templateSuffix" IS NOT NULL
  AND v."whatsappTemplateSuffix" IS NULL;
