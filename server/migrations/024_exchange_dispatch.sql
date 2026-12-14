-- Existing exchanges have no declaration of dispatch; receipt is independent.
ALTER TABLE exchanges
  ADD COLUMN "fromSentAt" timestamptz,
  ADD COLUMN "fromMailType" text CHECK ("fromMailType" IN ('ordinary', 'registered')),
  ADD COLUMN "fromTrackingNumber" text CHECK ("fromTrackingNumber" ~ '^[A-Z0-9-]{1,64}$'),
  ADD CONSTRAINT exchange_from_dispatch CHECK (
    ("fromSentAt" IS NULL) = ("fromMailType" IS NULL)
    AND ("fromSentAt" IS NULL OR status IN ('approved', 'completed'))
    AND ("fromTrackingNumber" IS NULL OR "fromMailType" IS NOT DISTINCT FROM 'registered')
  ),
  ADD COLUMN "toSentAt" timestamptz,
  ADD COLUMN "toMailType" text CHECK ("toMailType" IN ('ordinary', 'registered')),
  ADD COLUMN "toTrackingNumber" text CHECK ("toTrackingNumber" ~ '^[A-Z0-9-]{1,64}$'),
  ADD CONSTRAINT exchange_to_dispatch CHECK (
    ("toSentAt" IS NULL) = ("toMailType" IS NULL)
    AND ("toSentAt" IS NULL OR status IN ('approved', 'completed'))
    AND ("toTrackingNumber" IS NULL OR "toMailType" IS NOT DISTINCT FROM 'registered')
  );
