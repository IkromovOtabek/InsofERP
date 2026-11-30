-- Yangi enum qiymati (TAG) alohida migratsiyada ishlatiladi (bir tranzaksiyada qo'shib ishlatib bo'lmaydi)
-- Boshlang'ich mijoz belgilari (Sozlamalar → Belgilar'da tahrirlanadi)
INSERT INTO "CrmOption" ("id", "kind", "code", "label", "sort", "isActive") VALUES
  ('crmtag_saqlangan', 'TAG', 'saqlangan', 'Saqlangan', 10, true),
  ('crmtag_doimiy', 'TAG', 'doimiy', 'Doimiy mijoz', 20, true),
  ('crmtag_prays', 'TAG', 'prays', 'Prays berilgan', 30, true),
  ('crmtag_zayavka', 'TAG', 'zayavka', 'Zayavka bergan', 40, true)
ON CONFLICT ("kind", "code") DO NOTHING;
