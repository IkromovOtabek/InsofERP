-- Boshlang'ich voronka va rad sabablari (CRM → Sozlamalar'da tahrirlanadi; amoCRM importi o'z voronkalarini qo'shadi)
INSERT INTO "CrmPipeline" ("id", "name", "sort", "isActive") VALUES ('crmpipe_asosiy', 'Asosiy voronka', 10, true)
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "CrmStage" ("id", "pipelineId", "name", "kind", "color", "sort") VALUES
  ('crmst_saralanmagan', 'crmpipe_asosiy', 'Saralanmagan', 'UNSORTED', 'slate', 0),
  ('crmst_yangi', 'crmpipe_asosiy', 'Yangi mijoz', 'OPEN', 'blue', 10),
  ('crmst_maslahat', 'crmpipe_asosiy', 'Maslahatlashmoqda', 'OPEN', 'violet', 20),
  ('crmst_joy', 'crmpipe_asosiy', 'Joy ko''radi', 'OPEN', 'amber', 30),
  ('crmst_taklif', 'crmpipe_asosiy', 'Taklif yuborildi', 'OPEN', 'blue', 40),
  ('crmst_zakaz', 'crmpipe_asosiy', 'Zakaz qabul qilindi', 'OPEN', 'green', 50),
  ('crmst_won', 'crmpipe_asosiy', 'Muvaffaqiyatli', 'WON', 'green', 900),
  ('crmst_lost', 'crmpipe_asosiy', 'Rad etildi', 'LOST', 'red', 910)
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "CrmOption" ("id", "kind", "code", "label", "sort", "isActive") VALUES
  ('crmloss_qimmat', 'LOSS_REASON', 'qimmat', 'Juda qimmat', 10, true),
  ('crmloss_ehtiyoj', 'LOSS_REASON', 'ehtiyoj', 'Ehtiyoj yo''qoldi', 20, true),
  ('crmloss_shart', 'LOSS_REASON', 'shart', 'Shartlar to''g''ri kelmadi', 30, true),
  ('crmloss_raqobat', 'LOSS_REASON', 'raqobat', 'Boshqani tanladi', 40, true),
  ('crmloss_hudud', 'LOSS_REASON', 'hudud', 'Boshqa hudud', 50, true),
  ('crmloss_raqam', 'LOSS_REASON', 'raqam', 'Noto''g''ri raqam', 60, true),
  ('crmloss_javobsiz', 'LOSS_REASON', 'javobsiz', 'Javob bermadi (bir necha marta)', 70, true)
ON CONFLICT ("kind", "code") DO NOTHING;
