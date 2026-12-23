-- Skladdan berilgan mol logistikaga xarajat emas (2026-12-23): xarajat — kassadan chiqqan pul, sklad chiqimi faqat mol kimga
-- ketganini ko'rsatadi. Shu qoidagacha yozilganlari bekor qilinadi (o'chirilmaydi, AuditLog'da qoladi):
--   LogisticsTx refType "StockIssue" (Sklad → Chiqim → transport) va uning transport xarajati,
--   dispetcher omboridan berilgan zapchastning transport xarajati (StockMove refType "DispatchPart").
-- Yopilgan oy o'zgarmaydi: o'sha oydagi yozuvlar joyida qoladi.

-- Dispetcher omboridan berilgani qaysi mashinaga — endi xarajat yozuvidan emas, sklad harakatining o'zidan o'qiladi
UPDATE "StockMove" m SET "vehicleId" = x."vehicleId"
FROM (SELECT id, "vehicleId" FROM "TransportExpense" UNION ALL SELECT id, "vehicleId" FROM "FuelLog") x
WHERE m."refType" IN ('DispatchPart', 'DispatchPartStorno', 'DispatchFuel', 'DispatchFuelStorno') AND m."refId" = x.id AND m."vehicleId" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "PeriodClose" p WHERE p.section = 'sklad' AND p.month = insof_period_month(m.date::text, 'ts'));

WITH lx AS (
  UPDATE "LogisticsTx" t
  SET "cancelledAt" = now() AT TIME ZONE 'UTC', "cancelledById" = t."createdById", "cancelReason" = 'Skladdan berilgani xarajat emas — xarajat kassadan chiqqan pul'
  WHERE t."refType" = 'StockIssue' AND t."cancelledAt" IS NULL
    AND NOT EXISTS (SELECT 1 FROM "PeriodClose" p WHERE p.section = 'logistika' AND p.month = insof_period_month(t.date::text, 'ts'))
  RETURNING t.id, t."createdById", t."docNo", t.amount, t."transportExpenseId"
), te AS (
  UPDATE "TransportExpense" e
  SET "cancelledAt" = now() AT TIME ZONE 'UTC', "cancelledById" = e."createdById", "cancelReason" = 'Skladdan berilgani xarajat emas — xarajat kassadan chiqqan pul'
  WHERE e."cancelledAt" IS NULL
    AND (e.id IN (SELECT "transportExpenseId" FROM lx) OR e.id IN (SELECT "refId" FROM "StockMove" WHERE "refType" = 'DispatchPart'))
    AND NOT EXISTS (SELECT 1 FROM "PeriodClose" p WHERE p.section = 'logistika' AND p.month = insof_period_month(e.date::text, 'ts'))
  RETURNING e.id, e."createdById", e.amount
)
INSERT INTO "AuditLog" (id, "userId", action, entity, "entityId", before, after, "createdAt")
SELECT gen_random_uuid()::text, r."createdById", 'STATUS_CHANGE', r.entity, r.id, '{"cancelledAt": null}'::jsonb,
  jsonb_build_object('status', 'CANCELLED', 'via', 'migratsiya', 'reason', 'Skladdan berilgani xarajat emas', 'docNo', r.doc, 'amount', r.amount), now() AT TIME ZONE 'UTC'
FROM (
  SELECT id, "createdById", 'LogisticsTx' AS entity, "docNo" AS doc, amount FROM lx
  UNION ALL SELECT id, "createdById", 'TransportExpense', NULL, amount FROM te
) r;
