# Kameralarni ulash — Insof Kamera 1.4

Kamera yoki registrator (NVR/DVR) bilan bir tarmoqdagi doim yoniq kompyuterga kichik dastur — **Insof Kamera** — o'rnatiladi.
U kameradan tasvir oladi va ERP'ga o'zi chiqadi. Routerda port ochilmaydi, video faqat kimdir ko'rayotganda uzatiladi.

> **Holat:** haqiqiy Hikvision qurilmada jonli tasvir, arxiv va burish (PTZ) hali tasdiqlanmagan. Birinchi ulashda oxiridagi «Ulagandan keyin tekshiring» ro'yxatidan o'ting.

## 1. Avval kamerada tayyorlang

Hikvision sahifasini (`http://<kamera IP>`) administrator bilan oching. Menyu nomlari modelga qarab biroz farq qilishi mumkin.

1. **Alohida hisob oching:** Configuration → System → User Management → Add. Nomi masalan `insof`, turi User yoki Operator.
   Ruxsatlardan faqat keraklisini belgilang: Live View; arxiv kerak bo'lsa — Playback; kamera buriladigan bo'lsa — PTZ Control.
   `admin` hisobini ERP uchun ishlatmang.
2. **Sub oqim (Sub-stream) kodekini H.264 qiling:** Configuration → Video/Audio → Video → Stream Type: Sub Stream → Video Encoding: H.264.
   Tavsiya: 640×360 yoki 704×576, 15 kadr/s, 512 Kbit/s, I Frame Interval 30 (2 soniya). Kameralar devori shu oqimni ko'rsatadi.
   Asosiy oqim H.265 bo'lib qolishi mumkin.
3. **Vaqtni to'g'rilang** (Time Settings → NTP). Arxiv qurilmaning o'z soati bo'yicha qidiriladi.
4. **IP manzil o'zgarmasin:** kamerada statik IP yoki routerda DHCP reservation qo'ying.

NVR bo'lsa, bularning hammasi NVR'da qilinadi: hisob ham, sub oqim ham.

### Yakka kamerami yoki NVR?

| | NVR/DVR orqali | Yakka kamera |
|---|---|---|
| Nechta marta ulanadi | Bir marta — hamma kanallar ro'yxati chiqadi | Har kamera alohida |
| Arxiv | Registrator diskidan | Faqat kamerada xotira kartasi bo'lsa va unga yozilayotgan bo'lsa |
| Oqim manzili | 1-kanal `101`/`102`, 2-kanal `201`/`202` | `101` (asosiy), `102` (sub) |

NVR bor bo'lsa, NVR'ni ulang. Shu kamerani yana alohida qo'shmang — ERP'da ikki marta ko'rinadi.

## 2. Dasturni o'rnating

ERP → **Kameralar → Ulash** → kompyuter nomini yozing, turini (Windows yoki Mac) tanlang va faylni oling.
Faylda shu kompyuterning maxfiy kaliti bor: boshqaga yubormang, o'rnatgach o'chirib tashlang.

**Windows.** Faylni ikki marta bosing, administrator ruxsatini bering. Node.js va ffmpeg yo'q bo'lsa, o'zi o'rnatadi.

**Mac.** Avval Homebrew orqali: `brew install node ffmpeg`. Keyin Terminal'da (fayl nomi boshqacha bo'lsa, o'shani yozing):

```bash
bash ~/Downloads/insof-kamera-ornatish.command
```

Brauzer yuklagan faylda bajarish huquqi bo'lmaydi, shuning uchun ikki marta bosish ishlamasligi mumkin. `sudo` kerak emas.

- macOS «node lokal tarmoqdagi qurilmalarni topmoqchi» deb so'rasa, **Allow** bosing. Keyin yoqish: System Settings → Privacy & Security →
  Local Network → `node` (va `ffmpeg`). Ruxsat bo'lmasa, kamera to'g'ri kiritilsa ham «javob bermadi» chiqadi.
- «8377-port band» desa, dastur qo'lda ishga tushirilgan: o'sha oynada Ctrl+C bosing va faylni qayta oching.
- Mac uxlasa yoki foydalanuvchi tizimdan chiqsa, dastur ham to'xtaydi. Doimiy ish uchun uyqu rejimini o'chiring.
- O'chirish (qurilmalar ro'yxati `~/InsofKamera` da qoladi):

```bash
launchctl bootout gui/$(id -u)/uz.insof.kamera
rm ~/Library/LaunchAgents/uz.insof.kamera.plist
```

## 3. Kamerani qo'shing (asosiy yo'l — ERP ichida)

ERP → **Kameralar → Ulash**:

1. Kompyuterni tanlang (yonida «aloqada» bo'lsin).
2. **Tarmoqdan qidirish** ro'yxatidan qurilmani tanlang yoki IP va portni o'zingiz kiriting (odatda HTTP 80, RTSP 554).
3. 1-bo'limda ochgan login va parolni kiriting. Parol brauzerda shifrlanadi va uni faqat kamera kompyuteri ocha oladi;
   ERP bazasida saqlanmaydi. «Kalit izi» kompyuterdagi http://127.0.0.1:8377 sahifasidagi bilan bir xil bo'lsin.
4. **Tekshirish** — model, kanallar va har kanaldan bitta surat chiqadi.
5. Kerakli kanallarni belgilang, nom, obyekt va joyini yozing, saqlang.
6. Jonli tasvirni ochib, nomi haqiqiy joyiga mosligini tekshiring.

**Zaxira yo'l.** ERP'dagi usta ishlamasa, kamera kompyuterining o'zida http://127.0.0.1:8377 ni oching. Bu sahifa faqat shu kompyuterdan
ochiladi. Qo'shilgan kamera ERP'da o'zi paydo bo'ladi.

## 4. Xatolar

| Nima ko'rinadi | Sababi | Nima qilish kerak |
|---|---|---|
| Login yoki parol noto'g'ri | Parol xato, hisob o'chirilgan yoki huquqi yetmaydi | Shu login bilan kameraning o'z sahifasiga kirib ko'ring. Kirsa — hisob ruxsatlarini tekshiring |
| Hisob qulflangan | Bir necha marta xato parol kiritilgan | Taxmin qilmang. Odatda 30 daqiqa kuting, keyin to'g'ri parolni bir marta kiriting |
| Qurilma javob bermadi | IP o'zgargan, kamera o'chiq, boshqa tarmoq, Mac'da Local Network ruxsati yo'q | Shu kompyuter brauzerida `http://<IP>` ochilishini tekshiring |
| Model topildi, tasvir yo'q | RTSP port yopiq yoki boshqa | Network → Advanced/Basic Settings → Port: RTSP (odatda 554) raqamini tekshiring |
| Kamera protokoli aniqlanmadi | HTTP port noto'g'ri yoki ISAPI/ONVIF o'chiq | Portni tekshiring; Network → Integration Protocol da ONVIF'ni yoqing (ONVIF uchun alohida hisob ochiladi) |
| Tasvir qora yoki brauzer ocholmaydi | Sub oqim H.265 | Sub oqimni H.264 qiling. ERP o'girib bera oladi, lekin bu kompyuterni yuklaydi, bir vaqtda ko'pi 3 ta |
| Hamma kamera «aloqa yo'q» | Kompyuter o'chiq, uxlagan yoki internet yo'q | Kompyuterni yoqing, 8377 sahifasida ERP holatini ko'ring |
| Dastur kaliti o'zgargan | Papka o'chirilgan yoki dastur boshqa kompyuterga ko'chirilgan | ERP'dan shu kompyuter uchun yangi o'rnatish faylini oling |
| Bitta kamera ikki marta | NVR orqali ham, alohida ham qo'shilgan | Bittasini o'chiring |

### Arxiv nega ochilmaydi?

ERP yozuvni saqlamaydi — uni registrator yoki kameraning o'zidan oladi. Ochilmasa, tartib bilan tekshiring:

1. Qurilmada disk yoki xotira kartasi bormi, yozish yoqilganmi (Storage → Schedule Settings)? Qurilmaning o'z sahifasida Playback ochiladimi?
2. O'sha kunning yozuvi ustidan yangisi yozilib ketmaganmi?
3. Hisobda Playback ruxsati bormi?
4. Qurilma soati to'g'rimi?
5. Hikvision yoki Dahua sifatida ulanganmi? ONVIF, RTSP havola va go2rtc orqali ulangan kamerada arxiv ERP'da ochilmaydi.

## 5. go2rtc — shart emas

Hikvision, Dahua va ONVIF kameralar uchun go2rtc **kerak emas**: dastur kameraga ffmpeg bilan o'zi ulanadi. Sahifadagi «go2rtc javob
bermadi» degan yozuv kamera ishlamasligining sababi emas — bu qo'shimcha dastur o'rnatilmaganini bildiradi, xolos.
U faqat nostandart manbalar uchun (kamerani boshqa yo'l bilan ulab bo'lmasa) foydali.

Kerak bo'lsa (Mac): `bash scripts/kamera/go2rtc-ornatish.sh`. Skript rasmiy relizni belgisini (sha256) tekshirib `~/InsofKamera` ga qo'yadi va
`go2rtc.yaml` yaratadi, mavjud fayllarni almashtirmaydi. Oqimlarni shu faylga yozing, kamera dasturini qayta ishga tushiring:

```bash
launchctl kickstart -k gui/$(id -u)/uz.insof.kamera
```

`go2rtc.yaml` da parol ochiq turadi. API'sida login yo'q, shuning uchun manzili doim `127.0.0.1` bo'lib qolsin.
Skript buyruq bajaradigan modullarni (`exec`, `echo`, `expr`, `ffmpeg`) ham yoqmaydi. O'zingiz yozgan eski `go2rtc.yaml` da bu himoya bo'lmaydi.

## 6. Xavfsizlik qoidalari

- Kamera, NVR, go2rtc va 8377 portlarini routerda internetga **ochmang**; UPnP'ni o'chiring.
- Kamera uchun alohida, faqat kerakli huquqli hisob. Standart yoki hamma joyda bir xil parol qo'ymang.
- Parolni chat, Telegram yoki Excel'da yubormang — faqat ulash formasiga kiriting. Parolni taxmin qilib ko'rmang, qurilma qulflanadi.
- Kompyuter yo'qolsa yoki almashtirilsa: ERP → Ulash → **Uzish** (kalit darhol ishlamay qoladi), keyin kamera hisobining parolini almashtiring.
- `~/InsofKamera` (Windows: `C:\ProgramData\InsofKamera`) papkasini nusxalamang: ichida shifrlangan parollar ham, ularni ochadigan kalit ham bor.
- 8377 sahifasida parol yo'q: shu kompyuterda ishlaydigan har qanday dastur unga murojaat qila oladi. Kompyuterda begona dastur va umumiy hisob bo'lmasin.

## Ulagandan keyin tekshiring

- [ ] Har kanal ochildi, nomi haqiqiy joyiga mos
- [ ] Asosiy oqim (katta ekran) ochildi
- [ ] Arxivdan ma'lum vaqtdagi voqea topildi va vaqti to'g'ri
- [ ] Burish (PTZ) bosilganda kamera burildi va qo'yib yuborganda to'xtadi
- [ ] Kamera kabeli uzilganda ERP'da «aloqa yo'q» chiqdi, ulanganda tiklandi
- [ ] Kompyuter qayta yoqilganda (Mac'da tizimga kirilganda) dastur o'zi ishga tushdi
