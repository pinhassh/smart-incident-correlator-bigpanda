-- CreateEnum
CREATE TYPE "Severity" AS ENUM ('INFO', 'WARNING', 'CRITICAL');

-- CreateEnum
CREATE TYPE "IncidentStatus" AS ENUM ('OPEN', 'CLOSED');

-- CreateTable
CREATE TABLE "Alert" (
    "id" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL,
    "host" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "severity" "Severity" NOT NULL,
    "message" TEXT NOT NULL,
    "tags" TEXT[],
    "fingerprint" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "incidentId" TEXT,

    CONSTRAINT "Alert_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Incident" (
    "id" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "service" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "status" "IncidentStatus" NOT NULL DEFAULT 'OPEN',
    "severity" "Severity" NOT NULL,
    "firstSeen" TIMESTAMP(3) NOT NULL,
    "lastSeen" TIMESTAMP(3) NOT NULL,
    "alertCount" INTEGER NOT NULL DEFAULT 0,
    "hosts" TEXT[],
    "triggeredByRule" TEXT NOT NULL,
    "correlationReason" TEXT NOT NULL,
    "mergedIntoId" TEXT,

    CONSTRAINT "Incident_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CorrelationDecision" (
    "id" TEXT NOT NULL,
    "alertId" TEXT NOT NULL,
    "incidentId" TEXT NOT NULL,
    "rule" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "details" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CorrelationDecision_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Alert_incidentId_idx" ON "Alert"("incidentId");

-- CreateIndex
CREATE INDEX "Alert_fingerprint_timestamp_idx" ON "Alert"("fingerprint", "timestamp");

-- CreateIndex
CREATE INDEX "Alert_service_timestamp_idx" ON "Alert"("service", "timestamp");

-- CreateIndex
CREATE INDEX "Alert_tags_idx" ON "Alert" USING GIN ("tags" array_ops);

-- CreateIndex
CREATE INDEX "Incident_status_fingerprint_lastSeen_idx" ON "Incident"("status", "fingerprint", "lastSeen");

-- CreateIndex
CREATE INDEX "Incident_mergedIntoId_idx" ON "Incident"("mergedIntoId");

-- CreateIndex
CREATE INDEX "CorrelationDecision_incidentId_createdAt_idx" ON "CorrelationDecision"("incidentId", "createdAt");

-- AddForeignKey
ALTER TABLE "Alert" ADD CONSTRAINT "Alert_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Incident" ADD CONSTRAINT "Incident_mergedIntoId_fkey" FOREIGN KEY ("mergedIntoId") REFERENCES "Incident"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CorrelationDecision" ADD CONSTRAINT "CorrelationDecision_incidentId_fkey" FOREIGN KEY ("incidentId") REFERENCES "Incident"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ---------------------------------------------------------------------------
-- Hand-written from here down.
--
-- Prisma's schema language has no way to express a partial index, so this one
-- is declared directly in SQL. Introspection ignores indexes carrying a WHERE
-- clause, so `prisma migrate diff` stays empty and will not try to drop it.
--
-- At most one OPEN incident may exist per fingerprint. Postgres enforces that
-- across connections, so two workers racing on the same fingerprint cannot both
-- create an incident: the loser takes a unique violation and retries down the
-- attach path. A plain UNIQUE index would be wrong -- once an incident is
-- CLOSED, the same fingerprint must be free to open a new one.
-- ---------------------------------------------------------------------------

CREATE UNIQUE INDEX "incident_open_fingerprint_uniq"
    ON "Incident" ("fingerprint")
    WHERE "status" = 'OPEN'::"IncidentStatus";
