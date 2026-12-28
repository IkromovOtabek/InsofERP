# Kameralar 1.4 — prodga tayyorgarlik

Foydalanuvchi qo'llanmasi: [`docs/kamera-ulash.md`](../kamera-ulash.md). Umumiy deploy tartibi: [`PLATFORMA.md`](PLATFORMA.md).
Prod haqidagi raqamlar hujjat va oldingi o'lchovlardan olingan — deploydan oldin serverda qayta tekshiriladi.

> **OGOHLANTIRISH — deploy zavodga ham boradi.** `src/kamera/insof-kamera.mjs` o'zgargan har deploydan keyin **hamma korxonaning hamma
> kamera kompyuteri** bir necha daqiqada o'zini yangilaydi. Alohida tasdiq, bosqichma-bosqich tarqatish yoki «bitta zavodda sinab ko'rish»
> yo'q. Dasturda xato bo'lsa, u hamma joyga birdaniga yetadi. Shuning uchun deploy ish vaqtidan tashqarida va zavodda kompyuterga
> yetib bora oladigan odam bor paytda qilinadi.

## 1. Qanday ishlaydi

```
Kamera / NVR ──RTSP, ISAPI (lokal tarmoq)──► Insof Kamera (zavod kompyuteri, ffmpeg; go2rtc ixtiyoriy)
                                                   │ faqat chiquvchi HTTPS
                                                   ▼
                          nginx ──► insof-erp@<slug> (xotirada tarqatadi, diskka yozmaydi) ──► brauzer
```

VPS lokal IP'larga ulana olmaydi va ulanishi shart emas: so'rovni doim zavod boshlaydi. Server videoni qayta kodlamaydi.

## 2. Migratsiyalar

| Migratsiya | Nima qiladi | Xavf |
|---|---|---|
| `20261228135756_kamera_obyekt_hodisa` | `CameraSite`, `CameraEvent` jadvallari; `Camera` ga `info`, `location`, `siteId` | Faqat qo'shadi |
| `20261228140304_kamera_kalit_izi` | `Camera.removedAt`, `CameraAgent.publicKeyHash`; `siteId` bog'lanishi RESTRICT | Faqat qo'shadi; bog'lanish yangi, bo'sh ustunda |

`deploy.sh` ularni almashtirishdan oldin har korxona bazasiga qo'yadi. Eski kod yangi sxema bilan ishlayveradi, shuning uchun kod
qaytarilganda bazani qaytarish shart emas. Deploydan oldin har korxona bazasidan `pg_dump` zaxira olinadi.

## 3. Dasturning 1.3 → 1.4 yangilanishi

1. Korxona jarayoni qayta ishga tushadi, dastur keyingi `buyruq` so'rovida fayl belgisi (sha256) boshqaligini ko'radi.
2. Kimdir video ko'rayotgan bo'lsa, tugashini kutadi (ko'pi 6 soat). Keyin yuklaydi, belgisi va sintaksisini tekshiradi, eskisini
   `insof-kamera.eski.mjs` ga saqlaydi va qayta ishga tushadi.
3. Yangi nusxa 3 daqiqada ERP bilan bog'lana olmasa, oldingisi o'zi qaytadi va o'sha nusxa 24 soat qayta sinalmaydi.

**Avto-qaytarish faqat ERP bilan aloqani tekshiradi.** Dastur ulanib, lekin video bermasa, o'zi qaytmaydi — buni odam ko'rib, qaytaradi.

- Yangilanish o'rnatish faylini qayta ishga tushirmaydi: Windows papkasining kuchaytirilgan himoyasi faqat yangi fayl bilan o'rnatilganda qo'yiladi.
- 1.0.0 dagi kompyuterda avto-yangilanish yo'q — o'rnatish fayli bir marta qayta ochiladi.
- 1.4 birinchi ishga tushganda shifrlash kaliti yaratadi (`rsa.enc`); ERP uning izini eslab qoladi. Papka o'chirilsa — yangi o'rnatish fayli kerak.
- Yangilangani ERP → Ulash sahifasida versiyadan ko'rinadi: hamma kompyuter `1.4.0` bo'lguncha kuzating.

## 4. nginx

Repodagi `nginx-tenant.conf` va kamera talablari (`SERVER.md` bo'yicha `insof-erp.uz` sayti shu shablondan):

| Sozlama | Shablonda | Kerak | Xulosa |
|---|---|---|---|
| `client_max_body_size` | 16m | natija 6 MB, video bo'lagi 8 MB | Yetarli |
| `proxy_read_timeout` | 120s | `buyruq` 25 s kutadi, devor har 10 s belgi yuboradi | Yetarli |
| `proxy_buffering` | standart (yoqiq) | video uchun o'chiq | Ilova `X-Accel-Buffering: no` beradi. `oqim` da bor; `devor` va `yuklab` javobida ham **bo'lishi shart** |
| `limit_req` | `/api/kamera` da yo'q | yo'q | To'g'ri, shunday qolsin |
| `access_log` | hammasi yoziladi | video bo'laklarisiz | **O'zgartirish tavsiya qilinadi** |

Demak majburiy o'zgarish yo'q. Amaldagi faylni baribir tekshiring — u shablondan farq qilishi mumkin.

**Tavsiya.** Har oqim sekundiga ~2 ta so'rov yuboradi: 16 oqim ≈ 32 so'rov/s ≈ soatiga 115 ming log qatori (~25–30 MB). Bundan tashqari nginx
har bo'lakni avval diskka yozadi. Har korxona sayti `server {}` ichiga:

```nginx
location = /api/kamera/agent/oqim {
    access_log off;
    client_body_buffer_size 512k;
    proxy_request_buffering off;
    proxy_pass http://127.0.0.1:__PORT__;
}
```

`__PORT__` — shu korxona porti. Ichida `proxy_set_header` yozmang (server darajasidagi sarlavhalar bekor bo'ladi).

**Agent yo'liga past `limit_req` qo'ymang.** Zavodning hamma so'rovi bitta IP'dan keladi; 30–120 so'rov/daqiqa oqimni darhol uzadi.
Himoya kerak bo'lsa, faqat kaliti noto'g'ri so'rovlar ilova ichida cheklansin. nginx'da majbur bo'lsa: alohida zona, kamida `rate=100r/s`, `burst=200 nodelay`.

## 5. Trafik va xotira

Hisob taxminiy: sub oqim 512 Kbit/s – 1 Mbit/s, asosiy oqim 4–6 Mbit/s, ustiga ~5% HTTPS sarfi.

| Holat | Zavod uplink'i | VPS kirish | VPS chiqish |
|---|---|---|---|
| 16 sub oqim, 1 kishi | 8–17 Mbit/s | 8–17 | 8–17 |
| 16 sub oqim, 5 kishi | 8–17 (o'zgarmaydi) | 8–17 | 42–84 |
| + 1 asosiy oqim | +4–6 | +4–6 | +4–6 har ko'ruvchiga |
| Hech kim ko'rmayapti | ~0 | ~0 | ~0 |

- Zavod interneti **yuklash (upload)** tezligi bilan o'lchanadi: 16 kameralik devor uchun kamida 20 Mbit/s bo'sh joy kerak. Kam bo'lsa — 4 yoki 9 kamera,
  yoki sub oqimni 256–384 Kbit/s qiling. Uplink to'lsa, zavoddagi boshqa ishlar ham sekinlashadi.
- 16 sub oqim kuniga 8 soat ochiq tursa: kuniga ~30–60 GB, 26 kunda ~0,8–1,6 TB har yo'nalishda. VPS tarifidagi trafik chegarasini oldindan aniqlang.

**ERP jarayoni xotirasi** (hub chegaralari bo'yicha, eng yomon holat):

| Nima | Hisob | MB |
|---|---|---|
| Sub oqim buferi | 16 × 3 MB | 48 |
| Asosiy oqim buferi | 4 × 12 MB | 48 |
| Sekin ko'ruvchilar navbati | 64 × 4 MB | 256 |
| Jami kameralar | | **~350** |

Odatda bundan ancha kam. Lekin jarayonning o'zi ~490 MB (2026-11 o'lchovi), demak eng yomon holatda ~840 MB. Repodagi `insof-erp@.service` da
`MemoryMax=2G`, 2026-12-22 da esa serverda hali **900M** edi. 900M bilan kameralar butun ERP'ni sekinlashtiradi — deploydan oldin 2G qo'yiladi.
`deploy.sh` unit faylini o'zi almashtirmaydi, faqat ogohlantiradi. Server RAM'i 8 GB: bir nechta korxona bir vaqtda kamera ko'rsa, chegaralarni qayta hisoblang.

## 6. Aloqa usuli: hozirgi HTTPS yoki WireGuard

| | Hozirgi chiquvchi HTTPS | WireGuard VPN |
|---|---|---|
| Zavodda sozlash | O'rnatish fayli | Router yoki kompyuterda VPN, har zavodga kalit va alohida tarmoq manzili |
| Routerda port | Kerak emas | Kerak emas (zavod mijoz bo'lsa), VPS'da bitta UDP port ochiladi |
| VPS buzilsa | Tarmoqqa to'g'ridan-to'g'ri yo'l yo'q, lekin 7-bo'limdagi yangilanish xavfi bor | Kameralar tarmog'iga to'g'ridan-to'g'ri yo'l ochiladi |
| Korxonalar ajralishi | Har kompyuterga alohida kalit | Bir xil `192.168.1.x` tarmoqlar to'qnashadi, firewall qoidalari kerak |
| Kamera paroli | Zavod kompyuterida | Serverda bo'lishi kerak bo'ladi |
| Kechikish | 1–3 s (taxmin, o'lchanmagan) | RTSP uchun kamroq, lekin brauzerga baribir o'girish kerak |

**Tavsiya: HTTPS qolsin.** U kerakli narsani beradi, yangi port va server xizmati talab qilmaydi. WireGuard faqat zavodga kompyuter qo'yib bo'lmasa
yoki kamerani masofadan texnik sozlash kerak bo'lsa ko'riladi — faqat kamera IP'lariga ruxsat bilan.

### WebRTC va HLS nega yoqilmagan

- **WebRTC** — kechikishi past (<1 s), lekin zavod ham, xodim ham NAT ortida: ko'p hollarda TURN server (UDP portlar, qo'shimcha trafik) kerak bo'ladi.
  Kerak bo'ladigan payt: PTZ'ni sezilarli kechikishsiz boshqarish, ikki tomonlama ovoz.
- **HLS** — hamma qurilmada ochiladi, lekin kechikishi 6–15 s va bo'laklarni diskda yoki xotirada saqlaydi. Kerak bo'ladigan payt: `MediaSource`
  ishlamaydigan qurilmalar yoki bitta kamerani o'nlab kishi ko'rishi (u holda alohida media server, Next.js emas).

## 7. Qolgan xavflar

- **Yangilanish imzolanmagan (D1).** Dastur ERP bergan faylni sha256 bilan tekshiradi, lekin faylni ham, belgisini ham bitta server beradi. ERP serverini yoki
  deployni egallagan odam hamma zavod kompyuterida o'z kodini ishga tushira oladi. **Tavsiya:** Ed25519 imzo — yopiq kalit serverda emas, dasturchida;
  ochiq kalit dastur ichida; imzosiz nusxa qabul qilinmaydi. Birinchi imzo tekshiradigan versiya hozirgi yo'l bilan tarqaladi. Ungacha: `main` va serverga kirishni
  cheklang, har deployda `git diff` da `src/kamera/` ni alohida ko'ring.
- **8377 sahifasida parol yo'q.** Faqat shu kompyuterdan ochiladi, lekin undagi har qanday dastur murojaat qila oladi.
- **go2rtc API'sida login yo'q**, `exec:` manbasi esa buyruq bajaradi. O'rnatish skripti uni `127.0.0.1` ga bog'laydi, `exec` va shunga o'xshash modullarni yuklamaydi va
  versiyani (`v1.11.0`) qotiradi. Yangi xavfsizlik relizi chiqsa, skriptdagi versiya va sha256 birga yangilanadi; mavjud binar o'zi yangilanmaydi.
- **Haqiqiy qurilma va Windows'da sinov yo'q.** Windows o'rnatish faylining papka himoyasi qismi Windows'da ishga tushirilmagan.

- **Arxiv tezligi:** 2× va 4× registrator yozuvni real vaqtdan tez uzatsagina ishlaydi. Ulgurmasa pleyer o'zi 1× ga qaytadi va buni yozadi. Haqiqiy qurilmada sinalmagan.
- **HTTPS'dagi kamera sertifikati tekshirilmaydi** (kameralarda u o'zi imzolangan). Shu tarmoqdagi hujumchi o'zini kamera qilib ko'rsatishi mumkin. Kameralarni alohida VLAN'da saqlang.
- **RTSP:** ba'zi eski kameralar faqat Basic so'raydi, unda parol zavod tarmog'i ichida ochiq ketadi. Kamerada RTSP Authentication: digest qiling.
- **go2rtc** boshqaruv sahifasi (127.0.0.1:1984) loginsiz. Hikvision uchun kerak emas, shart bo'lmasa o'rnatmang.

## 8. Tekshiruv ro'yxati

**Deploydan oldin**
- [ ] `tsc`, `eslint`, kamera testlari va `bash scripts/qa/run-all.sh` — 0 xato
- [ ] Haqiqiy Hikvision'da lokal sinov: jonli, sub/asosiy, arxiv, PTZ, parol xatosi
- [ ] 1.3 → 1.4 va 1.4 → 1.3 yangilanishi sinov kompyuterida tekshirilgan, saqlangan qurilmalar joyida
- [ ] Windows'da o'rnatish fayli ikki holatda: yangi kompyuter va oldingi o'rnatish ustidan (kameralar saqlandi)
- [ ] Har korxona bazasidan `pg_dump`
- [ ] Amaldagi xotira chegarasi 2G (`2147483648`) ekani
- [ ] Amaldagi nginx: `client_max_body_size` ≥ 8m, `/api/kamera` da `limit_req` yo'q
- [ ] Serverdagi bo'sh RAM va disk, VPS trafik chegarasi
- [ ] Zavodda aloqa odami bor, ish vaqti emas

Serverda tekshirish (faqat o'qiydi):

```bash
systemctl show insof-erp@insof -p MemoryMax -p MemoryCurrent
sudo nginx -T 2>/dev/null | grep -nE 'server_name|client_max_body_size|proxy_read_timeout|limit_req |location .*kamera'
free -m
```

Unit fayli eski bo'lsa (ERP qayta ishga tushadi):

```bash
cd /var/www/insof-erp
sudo install -m 644 docs/deploy/insof-erp@.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl restart insof-erp@insof
```

**Deploydan keyin**
- [ ] `/api/health` hamma korxonada 200
- [ ] ERP → Ulash: har kompyuter «aloqada», versiyasi 1.4.0 (kimdir video ko'rayotgan bo'lsa kechikadi)
- [ ] Har kompyuterdan kamida bitta kamera jonli ochildi, arxiv ochildi
- [ ] Oddiy xodim o'ziga ruxsat berilmagan obyekt kamerasini ko'rmaydi
- [ ] 16 kameralik devor 10 daqiqa ochiq turganda `MemoryCurrent` barqaror
- [ ] Kameralar uzilishi haqida soxta xabar kelmadi
- [ ] nginx `error.log` da `/api/kamera` bo'yicha 413, 502, 504 yo'q

## 9. Qaytarish

| Muammo | Nima qilinadi |
|---|---|
| ERP ishlamayapti | `ROLLBACK=1 bash scripts/deploy.sh` — kod ham, zavod dasturi ham 1.3 ga qaytadi (belgi yana farq qiladi, dastur eski faylni o'zi yuklaydi) |
| Faqat zavod dasturi buzilgan | `src/kamera/insof-kamera.mjs` ni oldingi commitdan qaytarib yangi deploy. ERP 1.4 eski dastur bilan ishlaydi: jonli tasvir bor, ERP ichidan ulash va PTZ yo'q |
| Dastur ERP'ga umuman ulanmayapti | 3 daqiqada o'zi qaytadi. Qaytmasa — zavodda o'rnatish faylini qayta ochish |
| Kameralar serverni yuklayapti | Kamera ruxsatlarini vaqtincha olib tashlash; oqimlar 20 soniyada yopiladi |

Migratsiyalar qaytarilmaydi va shart emas. Eski kod `removedAt` ni bilmaydi: ro'yxatdan olingan kamera vaqtincha yana ko'rinishi mumkin.
Qaytarishdan keyin ham zavod dasturi versiyasini Ulash sahifasida tekshiring — kompyuter o'chiq bo'lsa, yoqilganda yangilanadi.
