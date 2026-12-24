#!/usr/bin/env bash
# Remont nazorati botini ulash — bitta buyruq (deploy foydalanuvchisi, serverda):
#
#   cd /var/www/insof-erp && bash scripts/set-remont-keys.sh              # korxona: insof
#   cd /var/www/insof-erp && SLUG=boshqa bash scripts/set-remont-keys.sh
#
# 1. Bot tokenini yashirin so'raydi (ekranga, shell tarixiga va jarayonlar ro'yxatiga chiqmaydi), Telegram'da tekshiradi.
# 2. tenants/<slug>.env ga REMONT_BOT_TOKEN ni yozadi (oldin zaxira nusxa, 600). TELEGRAM_WEBHOOK_SECRET yo'q bo'lsa yaratadi.
# 3. So'rab, xizmatni qayta ishga tushiradi va bot webhook'ini o'rnatadi.
# Qayta ishga tushirsa bo'ladi: Enter — token o'zgarmaydi, webhook qaytadan o'rnatiladi.
# Google jadval kaliti bu yerda EMAS: ERP → Remont nazorati → Sozlama (bazada shifrlanadi).
set -Eeuo pipefail

APP_DIR=${APP_DIR:-/var/www/insof-erp}
SLUG=${SLUG:-insof}
FILE=$APP_DIR/tenants/$SLUG.env
API=https://api.telegram.org

die()  { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }
ok()   { printf '  \033[1;32m✓\033[0m %s\n' "$*"; }
warn() { printf '  \033[1;33m•\033[0m %s\n' "$*"; }

[[ "$SLUG" =~ ^[a-z][a-z0-9-]*$ ]] || die "SLUG noto'g'ri: $SLUG"
[ "$(id -u)" != 0 ] || die "root bilan emas, deploy foydalanuvchisi bilan ishga tushiring"
[ -w "$FILE" ] || die "Sozlama fayli topilmadi yoki yozib bo'lmaydi: $FILE"
[ -f "$APP_DIR/current/scripts/remont-bot.ts" ] || die "Serverdagi versiyada remont boti yo'q — avval deploy qiling"
[ -t 0 ] || [ "${REMONT_KEYS_TEST:-}" = 1 ] || die "Skript interaktiv — terminalda ishga tushiring"
umask 077

# .env qiymati (fayl bajarilmaydi)
get() {
  local v; v=$(grep -E "^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=" "$FILE" | tail -n1 | cut -d= -f2- || true)
  v=${v#"${v%%[![:space:]]*}"}
  case "$v" in \"*) v=${v#\"}; v=${v%%\"*} ;; \'*) v=${v#\'}; v=${v%%\'*} ;; *) v=${v%%[[:space:]]*} ;; esac
  printf '%s' "$v"
}
# getMe → bot username'i. Token curl'ga stdin orqali beriladi: `ps` da ko'rinmaydi
bot_name() {
  printf 'url = "%s/bot%s/getMe"\n' "$API" "$1" | curl -sS -m 15 -K - 2>/dev/null \
    | sed -nE 's/.*"ok":true.*"username":"([A-Za-z0-9_]+)".*/\1/p'
}

old=$(get REMONT_BOT_TOKEN); url=$(get APP_URL); url=${url%/}
[[ "$url" =~ ^https:// ]] || die "$FILE ichida APP_URL https:// bilan yozilmagan"

echo
echo "Korxona: $SLUG · manzil: $url"
echo "Tokenni @BotFather beradi (/newbot). Yozganingiz ekranda ko'rinmaydi. Enter — hozirgi token qoladi."
while true; do
  read -r -s -p "Remont boti tokeni [hozir: $([ -n "$old" ] && echo bor || echo "yo'q")]: " new || die "Bekor qilindi"; echo
  new=$(printf '%s' "$new" | tr -d '[:space:]')
  token=${new:-$old}
  [ -n "$token" ] || { warn "Token kerak (chiqish: Ctrl+C)"; continue; }
  [[ "$token" =~ ^[0-9]{5,}:[A-Za-z0-9_-]{30,}$ ]] || { warn "Token 123456:ABC… ko'rinishida bo'ladi — qayta kiriting"; continue; }
  [ "$token" != "$(get TELEGRAM_BOT_TOKEN)" ] || { warn "Bu ERP botining tokeni. Remont uchun ALOHIDA bot kerak"; continue; }
  name=$(bot_name "$token" || true)
  [ -n "$name" ] && break
  warn "Telegram bu tokenni qabul qilmadi yoki javob bermadi — qayta kiriting"
done
ok "Bot topildi: @$name"

secret=$(get TELEGRAM_WEBHOOK_SECRET)
drop=""; add=""
if [ "$token" != "$old" ]; then drop=REMONT_BOT_TOKEN; add="REMONT_BOT_TOKEN=\"$token\""; fi
if [ -z "$secret" ]; then drop="$drop${drop:+|}TELEGRAM_WEBHOOK_SECRET"; add="$add${add:+$'\n'}TELEGRAM_WEBHOOK_SECRET=\"$(openssl rand -hex 24)\""; fi

if [ -n "$add" ]; then
  BAK="$FILE.bak-$(date +%Y%m%d-%H%M%S)"
  cp -p "$FILE" "$BAK"; chmod 600 "$BAK"
  TMP=$(mktemp "$FILE.tmp.XXXXXX"); trap 'rm -f "$TMP"' EXIT
  grep -vE "^[[:space:]]*(export[[:space:]]+)?($drop)[[:space:]]*=" "$FILE" > "$TMP" || true
  printf '%s\n' "$add" >> "$TMP"
  mv "$TMP" "$FILE"; trap - EXIT
  ok "Sozlama yozildi (zaxira: $BAK)"
else
  ok "Token o'zgarmadi"
fi

echo
read -r -p "ERP qayta ishga tushirilib (~20 soniya ochilmaydi), bot ulansinmi? [h/y]: " yes || yes=""
case "$yes" in
  h|H|ha|Ha|HA) ;;
  *) warn "To'xtatildi. Botni ulash uchun shu skriptni qayta ishga tushiring"; exit 0 ;;
esac

if [ -x /usr/local/sbin/insof-restart ]; then sudo /usr/local/sbin/insof-restart "insof-erp@$SLUG"; else sudo systemctl restart "insof-erp@$SLUG"; fi
port=$(get PORT); up=0
for _ in $(seq 1 60); do curl -fsS -m 3 -o /dev/null "http://127.0.0.1:$port/api/health" 2>/dev/null && { up=1; break; }; sleep 1; done
[ $up = 1 ] || die "ERP 60 soniyada javob bermadi: journalctl -u insof-erp@$SLUG -n 50"
ok "ERP ishlayapti"

cd "$APP_DIR/current"
ENV_FILE="$FILE" npm run --silent remont:webhook -- "$url" || die "Webhook o'rnatilmadi — skriptni qayta ishga tushiring"
ok "Bot ulandi: @$name"
echo
echo "Keyingi qadamlar:"
echo "  1. Botda /start bosing: https://t.me/$name"
echo "  2. Botni «Kunlik remont» guruhiga qo'shib, guruhda yozing: /remont_guruh@$name"
echo "  3. Ishchilar havolasi va Google jadval: $url/remont/sozlama"
