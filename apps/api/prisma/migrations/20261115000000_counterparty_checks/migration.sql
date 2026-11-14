-- CreateEnum
CREATE TYPE "CounterpartyVerdict" AS ENUM ('ok', 'attention', 'risk', 'not_found', 'error');

-- AlterTable
ALTER TABLE "tenders" ADD COLUMN     "customer_inn" TEXT,
ADD COLUMN     "customer_inn_candidates" JSONB,
ADD COLUMN     "customer_inn_searched_at" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "counterparty_checks" (
    "id" UUID NOT NULL,
    "inn" TEXT NOT NULL,
    "ogrn" TEXT,
    "name" TEXT,
    "kind" TEXT NOT NULL,
    "verdict" "CounterpartyVerdict" NOT NULL,
    "reasons_json" JSONB NOT NULL,
    "summary_json" JSONB,
    "raw_json" JSONB,
    "requests_used" INTEGER NOT NULL DEFAULT 0,
    "trigger" TEXT NOT NULL,
    "entity_type" TEXT,
    "entity_id" UUID,
    "error" TEXT,
    "checked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checked_by_id" UUID,

    CONSTRAINT "counterparty_checks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "counterparty_checks_inn_checked_at_idx" ON "counterparty_checks"("inn", "checked_at");

-- CreateIndex
CREATE INDEX "counterparty_checks_checked_at_idx" ON "counterparty_checks"("checked_at");

-- CreateIndex
CREATE INDEX "counterparty_checks_entity_type_entity_id_idx" ON "counterparty_checks"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "tenders_customer_inn_idx" ON "tenders"("customer_inn");

-- AddForeignKey
ALTER TABLE "counterparty_checks" ADD CONSTRAINT "counterparty_checks_checked_by_id_fkey" FOREIGN KEY ("checked_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Permissions. The seed does not run in production, so the permissions a release
-- needs are added here. prospects.* came with the previous release without a
-- migration and are added too. Nothing that exists is changed.
INSERT INTO "permissions" ("id", "code", "name", "updated_at") VALUES
  (gen_random_uuid(), 'counterparty.view', 'Просмотр проверок контрагентов', CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'counterparty.check', 'Запуск проверки контрагента', CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'prospects.view', 'Просмотр раздела «Поиск клиентов»', CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'prospects.create', 'Импорт найденных компаний', CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'prospects.update', 'Работа с найденными компаниями', CURRENT_TIMESTAMP),
  (gen_random_uuid(), 'prospects.delete', 'Удаление найденных компаний', CURRENT_TIMESTAMP)
ON CONFLICT ("code") DO NOTHING;

INSERT INTO "role_permissions" ("id", "role_id", "permission_id")
SELECT gen_random_uuid(), r."id", p."id"
FROM "roles" r
JOIN "permissions" p ON (r."code", p."code") IN (
  ('owner', 'counterparty.view'), ('owner', 'counterparty.check'),
  ('admin', 'counterparty.view'), ('admin', 'counterparty.check'),
  ('manager_head', 'counterparty.view'), ('manager_head', 'counterparty.check'),
  ('manager', 'counterparty.view'),
  ('owner', 'prospects.view'), ('owner', 'prospects.create'), ('owner', 'prospects.update'), ('owner', 'prospects.delete'),
  ('admin', 'prospects.view'), ('admin', 'prospects.create'), ('admin', 'prospects.update'), ('admin', 'prospects.delete'),
  ('manager_head', 'prospects.view'), ('manager_head', 'prospects.create'), ('manager_head', 'prospects.update')
)
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
