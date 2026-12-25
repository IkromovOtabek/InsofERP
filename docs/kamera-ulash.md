# Insof Kamera 1.3.0

## Registrator orqali ulash

1. ERP’da **Kameralar → Kameralarni ulash** bo‘limida o‘rnatish faylini oling. Fayl ichida maxfiy kalit bor.
2. Uni registrator bilan bir tarmoqdagi doim yoniq Windows kompyuterida ishga tushiring.
3. Shu kompyuterda http://127.0.0.1:8377 sahifasini oching. **Tarmoqdan qidirish** orqali registratorni tanlang yoki IP va HTTP portini kiriting.
4. Ko‘rish huquqi berilgan hisobdan foydalaning. ONVIF uchun qurilmada alohida hisob talab qilinishi mumkin. Media1 video bermasa, dastur GetServices orqali Media2 xizmatini izlaydi.
5. ERP’da har bir kanalni ochib, haqiqiy joyini tekshiring. Shundan keyin nomini va BRU bog‘lanishini belgilang. Arxiv kerak bo‘lsa, Hikvision yoki Dahua orqali ulanib, ma’lum vaqtdagi yozuvni tekshiring.

## Ixtiyoriy go2rtc

[go2rtc](https://github.com/AlexxIT/go2rtc/releases) alohida o‘rnatiladi. Agent bilan bitta kompyuterda ishlashi kerak. Quyidagi misol yangi mahalliy go2rtc.yaml uchun. Mavjud sozlamalarni almashtirmang.

```yaml
api:
  listen: "127.0.0.1:1984"
rtsp:
  listen: "127.0.0.1:8554"
webrtc:
  listen: ""
streams:
  darvoza: "rtsp://USER:PASSWORD@192.168.1.70:554/STREAM_PATH"
```

Namuna manzilini kameraning haqiqiy RTSP havolasiga almashtiring. Paroldagi maxsus belgilarni URL formatida kodlang. Faylda parol ochiq saqlanadi. Uni faqat xizmat hisobi va administratorlar o‘qiy oladigan joyda saqlang. Faylni ERP’ga yoki Git’ga yubormang.

1. go2rtc ishga tushgach, agent sahifasida **go2rtc orqali ulash → Oqimlarni olish** tugmasini bosing.
2. **Tekshirish va ulash** tugmasi FFmpeg yordamida bir kadr oladi. Tasvir kelmasa, kamera saqlanmaydi.
3. ERP’da surat va jonli videoni tekshiring. Kompyuter qayta yonganda go2rtc ham ishga tushishini tekshiring.

Bu usulda har bir oqim alohida qurilma hisoblanadi. Agentga 50 tagacha qurilma ulanadi. Oqim nomini 1–80 belgidan tuzing. Lotin harflari, raqam, pastki chiziq va defis ishlaydi. Nuqta birinchi belgidan keyin mumkin. Bir kamerani ikkala usulda qo‘shsangiz, ERP’da ikki marta ko‘rinadi.

Video mavjud HTTPS kanalidan uzatiladi. go2rtc orqali arxiv va bevosita WebRTC ko‘rish qo‘shilmagan. Routerda port ochish shart emas.
