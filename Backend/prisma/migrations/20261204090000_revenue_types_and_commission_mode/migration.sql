-- Two revenue types (collections, and HMO/NHIS scheme bills) and per-hospital commission mode.
CREATE TYPE "RevenueType" AS ENUM ('COLLECTION', 'SCHEME');
CREATE TYPE "CommissionMode" AS ENUM ('UNIFORM', 'PER_DEPARTMENT');

ALTER TABLE "Hospital"
  ADD COLUMN "commissionMode" "CommissionMode" NOT NULL DEFAULT 'UNIFORM',
  ADD COLUMN "commissionModeSince" DATE;
ALTER TABLE "Department" ADD COLUMN "kind" "RevenueType" NOT NULL DEFAULT 'COLLECTION';
ALTER TABLE "PaymentChannel" ADD COLUMN "kind" "RevenueType" NOT NULL DEFAULT 'COLLECTION';
ALTER TABLE "ImportBatch" ADD COLUMN "revenueType" "RevenueType" NOT NULL DEFAULT 'COLLECTION';
ALTER TABLE "RevenueReport" ADD COLUMN "revenueType" "RevenueType" NOT NULL DEFAULT 'COLLECTION';
