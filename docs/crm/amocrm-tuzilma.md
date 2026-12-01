# amoCRM (insofuz.amocrm.ru) tuzilmasi — Sotuv CRM uchun manba

2026-12-01 da amoCRM API'dan (faqat o'qish) olindi. Maqsad: Sotuv CRM'ni amoCRM o'rnini to'liq bosadigan qilish.

## Hajm
Jami 6 759 sdelka. Ochiq (yopilmagan) ~1 000: Asosiy voronka ~377, JBI ~447, Beton ~96, Yer 1.

## Voronkalar va bosqichlar (sdelka soni)
| Voronka | Bosqichlar |
|---|---|
| **Воронка** (asosiy, 9091154) | Неразобранное · YANGI MIJOZ (236) · maslahatlashib etvoradi (46) · JOY KO'RADI (43) · feedback (6) · Chinoz bo'yicha (5) · uy so'ragan (40) · Zakaz qabul qilindi (1) · Qarzdor · Успешно (32) · Не реализовано (1 243) |
| **Beton** (9780882) | Неразобранное · Yangi mijoz · gaplasha olmadim · Прораб (7) · salbiy (14) · ijobiy (25) · Doimiy mijoz (25) · Оплата/закрытие (37) · Не реализовано (73) |
| **Yer** (9973238) | Неразобранное · Yangi lid · 1-aloqa · Uchrashuv belgilandi · Ofisga keldi · feed back · Успешно · Не реализовано (199) |
| **JBI** (10282922) | Неразобранное · Квалифицирован (11) · Холодные звонки (33) · Новый лид (127) · Взят в работу (158) · Перезвон позже (50) · Оплата (10) · Прораб (11) · Постоянный клиент (47) · Успешно (4) · Не реализовано (4 275) |

## Sdelka maydonlari
- Qurilishi: Dom · Uchastka · Zavod · Do'kon · Boshqa
- Qayerdan keldi: Instagram · Telegram · Sayt · Telefon · Realizator guruh · Boshqa
- Obyekt joyi (matn), Mahsulot nomi: Plita · Beton · Stolba · FBS · Lotok · Kolsa, Soni (matn)
- Narx (price), mas'ul, rad sababi, yopilgan sana; UTM/fbclid/gclid (sayt formalaridan)

## Kontakt maydonlari
Lavozim: Prorab · Loyihachi · Kottedj · Uchastka/dacha · Dom · Hamkorlik · Zavod qurilishi · Nijiloy · Arenda · Boshqa; telefon (bir nechta), email.

## Ro'yxatlar
- Rad sabablari: Juda qimmat · Ehtiyoj yo'qoldi · Shartlar to'g'ri kelmadi · Boshqani tanladi · Boshqa hudud · Noto'g'ri raqam · 4 marta qo'ng'iroq + Telegram — javob yo'q
- Vazifa turlari: Bog'lanish · Uchrashuv · Multi-xizmat
- Teglar: Kiruvchi · Chiquvchi · O'tkazib yuborilgan · Mijoz javob bermadi · Target · Yer · excel · narxi qimmat · lokatsiya to'g'ri kelmadi · boshqa joy bilan ishlaydi
- Xodimlar: Asadbek, Mushtariy (faol), 101 Sardor (nofaol); guruh «Sotuv bo'limi»

## Ish stoli vidjetlari
Muddati o'tgan vazifalar · Bajarilgan vazifalar · Bajariladigan vazifalar · Vazifasiz sdelkalar (751) · Bosqichlar bo'yicha sdelkalar (soni + summa) · Maqsadlar (byudjet/soni bo'yicha) · Tizimdan foydalanish (xodim × vaqt) · Bugun/Kecha/Hafta/Oy.

## Ko'chirsa bo'ladigan ma'lumotlar (2026-12-01)
- Kontaktlar 5 872, kompaniyalar 376 (telefon, email, lavozim)
- Ochiq vazifalar 53; bajarilganlari 5 000 dan ortiq (tarix uchun)
- Izohlar: oddiy izoh + qo'ng'iroq yozuvlari (call_in/call_out: davomiylik, natija, onlinePBX yozuv havolasi)
- Teglar sdelka/kontaktlarda; rad sababi va yopilgan sana sdelkada
- Katalog (mahsulotlar) va chat shablonlari bo'sh — ko'chiriladigan narsa yo'q

## ERP'da qilingan (2026-12-01)
- Sdelkalar: `CrmPipeline` / `CrmStage` (UNSORTED, OPEN, WON, LOST) / `CrmDeal`; rad sababi — `CrmOption LOSS_REASON`.
  Vazifa va izoh sdelkaga bog'lanadi (`dealId`). Sahifalar: `/crm/sdelkalar` (doska, sudrab o'tkazish), `/crm/sdelkalar/[id]`,
  `/crm/sdelkalar/new`, `/crm/sdelkalar/yopilgan`; sozlamalar → «Voronkalar», «Rad sabablari»; Bosh sahifada sdelka vidjetlari.
- Ruxsat: `crm.deal` (tugma «Sdelkalar»).
- Import: `lib/crm/import/amo-deals.ts` (voronka/bosqich, sdelka, teg, vazifa, izoh, qo'ng'iroq — amoCRM id kaliti bilan,
  qayta ishga tushirish xavfsiz). Veb: CRM → Import → amoCRM («Sdelkalarni ham ko'chirish»).

## Prodda ko'chirish tartibi
1. amoCRM → Sozlamalar → Integratsiyalar → «Integratsiya yaratish» → Kalitlar → uzoq muddatli token (foydalanuvchi oladi).
2. Serverda zaxira: `pg_dump`.
3. Hisobot (yozmaydi), keyin `--yes` bilan yozish:
   `ENV_FILE=/var/www/insof-erp/tenants/<slug>.env AMO_DOMAIN=insofuz.amocrm.ru AMO_TOKEN=... npx tsx scripts/crm-amo-import.ts --save /tmp/amo.json`
   `ENV_FILE=... npx tsx scripts/crm-amo-import.ts --dump /tmp/amo.json --yes`
   Veb-import ham ishlaydi, lekin 6 759 sdelka + izohlar bir necha daqiqa oladi — nginx timeout'idan qochish uchun skript afzal.
4. Xodimlar ism bo'yicha moslanadi (Asadbek, Mushtariy); topilmasa — import qiluvchi (`--import-user <login>`).
