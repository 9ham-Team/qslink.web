-- NULL marks applications made before the receipt policy (including legacy imports).
ALTER TABLE exchanges
  ADD COLUMN "receiptPolicy" smallint CHECK ("receiptPolicy" = 1),
  ADD COLUMN "fromReceivedAt" timestamptz,
  ADD COLUMN "toReceivedAt" timestamptz,
  ADD COLUMN "fromRemindedAt" timestamptz,
  ADD COLUMN "toRemindedAt" timestamptz,
  ADD CONSTRAINT exchange_receipt_state CHECK (
    (status IN ('approved','completed') OR ("fromReceivedAt" IS NULL AND "toReceivedAt" IS NULL))
    AND (status = 'completed' OR "fromReceivedAt" IS NULL OR "toReceivedAt" IS NULL)
    AND (status <> 'completed' OR "receiptPolicy" IS NULL OR
         ("fromReceivedAt" IS NOT NULL AND "toReceivedAt" IS NOT NULL))
  );
