-- CreateEnum
CREATE TYPE "ProspectStatus" AS ENUM ('new', 'review', 'qualified', 'contact_approved', 'in_progress', 'won', 'lost');

-- CreateEnum
CREATE TYPE "ConsentStatus" AS ENUM ('unknown', 'opted_in', 'not_allowed');

-- CreateTable
CREATE TABLE "prospects" (
    "id" UUID NOT NULL,
    "company" TEXT NOT NULL,
    "inn" TEXT,
    "website" TEXT,
    "domain" TEXT,
    "country" TEXT NOT NULL DEFAULT 'Россия',
    "city" TEXT,
    "sector" TEXT,
    "problem" TEXT,
    "evidence_url" TEXT,
    "evidence_note" TEXT,
    "contact_email" TEXT,
    "contact_phone" TEXT,
    "consent_status" "ConsentStatus" NOT NULL DEFAULT 'unknown',
    "consent_basis" TEXT,
    "score" INTEGER NOT NULL DEFAULT 0,
    "score_reason" TEXT,
    "review_reason" TEXT,
    "status" "ProspectStatus" NOT NULL DEFAULT 'new',
    "proposal_draft" TEXT,
    "responsible_user_id" UUID,
    "client_id" UUID,
    "source" TEXT,
    "integration_id" UUID,
    "external_id" TEXT,
    "fingerprint" TEXT NOT NULL,
    "payload_json" JSONB,
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),
    "created_by" UUID,
    "updated_by" UUID,

    CONSTRAINT "prospects_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "prospects_status_score_idx" ON "prospects"("status", "score");

-- CreateIndex
CREATE INDEX "prospects_inn_idx" ON "prospects"("inn");

-- CreateIndex
CREATE INDEX "prospects_domain_idx" ON "prospects"("domain");

-- CreateIndex
CREATE INDEX "prospects_fingerprint_idx" ON "prospects"("fingerprint");

-- CreateIndex
CREATE INDEX "prospects_source_idx" ON "prospects"("source");

-- CreateIndex
CREATE INDEX "prospects_responsible_user_id_idx" ON "prospects"("responsible_user_id");

-- CreateIndex
CREATE INDEX "prospects_deleted_at_idx" ON "prospects"("deleted_at");

-- CreateIndex
CREATE INDEX "prospects_created_at_idx" ON "prospects"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "prospects_integration_id_external_id_key" ON "prospects"("integration_id", "external_id");

-- AddForeignKey
ALTER TABLE "prospects" ADD CONSTRAINT "prospects_responsible_user_id_fkey" FOREIGN KEY ("responsible_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prospects" ADD CONSTRAINT "prospects_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "prospects" ADD CONSTRAINT "prospects_integration_id_fkey" FOREIGN KEY ("integration_id") REFERENCES "integrations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

