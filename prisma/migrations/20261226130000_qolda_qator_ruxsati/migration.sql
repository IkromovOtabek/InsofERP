-- «Qo'lda qator» tugmalari alohida ruxsat bo'ldi: logistika.real_add (Realizatsiya) va logistika.ledger_add (Hisob varag'i).
-- Faqat ma'lumot: oldin shu tugmani ishlatgan (aniq amal ro'yxati saqlangan) xodim va lavozim shablonlari huquqini yo'qotmasin.
-- «rol bo'yicha», «to'liq», «ko'rish» va «yopiq» qiymatlarga tegilmaydi.
UPDATE "User" SET "perms" = jsonb_set("perms", '{logistika}', ("perms"->'logistika') || '["real_add"]'::jsonb)
WHERE jsonb_typeof("perms"->'logistika') = 'array' AND "perms"->'logistika' @> '["real_manual"]'::jsonb AND NOT "perms"->'logistika' @> '["real_add"]'::jsonb;

UPDATE "User" SET "perms" = jsonb_set("perms", '{logistika}', ("perms"->'logistika') || '["ledger_add"]'::jsonb)
WHERE jsonb_typeof("perms"->'logistika') = 'array' AND ("perms"->'logistika' @> '["ledger"]'::jsonb OR "perms"->'logistika' @> '["pay"]'::jsonb) AND NOT "perms"->'logistika' @> '["ledger_add"]'::jsonb;

UPDATE "WorkPosition" SET "perms" = jsonb_set("perms", '{logistika}', ("perms"->'logistika') || '["real_add"]'::jsonb)
WHERE jsonb_typeof("perms"->'logistika') = 'array' AND "perms"->'logistika' @> '["real_manual"]'::jsonb AND NOT "perms"->'logistika' @> '["real_add"]'::jsonb;

UPDATE "WorkPosition" SET "perms" = jsonb_set("perms", '{logistika}', ("perms"->'logistika') || '["ledger_add"]'::jsonb)
WHERE jsonb_typeof("perms"->'logistika') = 'array' AND ("perms"->'logistika' @> '["ledger"]'::jsonb OR "perms"->'logistika' @> '["pay"]'::jsonb) AND NOT "perms"->'logistika' @> '["ledger_add"]'::jsonb;
