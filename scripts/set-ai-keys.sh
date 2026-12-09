#!/usr/bin/env bash
# CRM AI agent kalitlarini korxona sozlamasiga yozish (tenants/<slug>.env):
#   ANTHROPIC_API_KEY   — Claude: qo'ng'iroq tahlili, jonli yordamchi, kunlik xulosa
#   MOHIR_API_KEY       — uzbekvoice.ai: ovozni matnga (o'zbek tili uchun eng aniq)
#   GROQ_API_KEY        — zaxira STT (bepul Whisper), ixtiyoriy
#   ONLINEPBX_DOMAIN    — masalan insof.onpbx.ru
#   ONLINEPBX_API_KEY   — onlinePBX kabineti → Интеграция → API
#   TELEGRAM_BOT_TOKEN  — @BotFather (odatda allaqachon bor)
#
#   cd /var/www/insof-erp && bash scripts/set-ai-keys.sh            # korxona: insof
#   cd /var/www/insof-erp && SLUG=boshqa bash scripts/set-ai-keys.sh
#
# Qiymat yashirin so'raladi (ekranga va shell tarixiga chiqmaydi). Enter — o'zgartirmaslik. «-» — qatorni o'chirish.
# Oldin zaxira nusxa olinadi (tenants/<slug>.env.bak-<vaqt>, 600). Faqat shu kalitlar qatori o'zgaradi, boshqasiga tegmaydi.
# Xizmatni o'zi qayta ishga tushirmaydi — oxirida buyruqni ko'rsatadi.
set -Eeuo pipefail

APP_DIR=${APP_DIR:-/var/www/insof-erp}
SLUG=${SLUG:-insof}
FILE=${ENV_FILE:-$APP_DIR/tenants/$SLUG.env}

die()  { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }
ok()   { printf '  \033[1;32m✓\033[0m %s\n' "$*"; }
skip() { printf '  \033[1;33m•\033[0m %s\n' "$*"; }

[[ "$SLUG" =~ ^[a-z0-9-]+$ ]] || die "SLUG noto'g'ri: $SLUG"
[ -f "$FILE" ] || die "Sozlama fayli topilmadi: $FILE"
[ -w "$FILE" ] || die "Faylga yozish huquqi yo'q: $FILE (deploy foydalanuvchisi bilan ishga tushiring)"
[ -t 0 ] || die "Skript interaktiv — terminalda ishga tushiring"
umask 077

# Joriy qiymat bormi (qiymatning o'zi chiqarilmaydi)
has_key() { grep -qE "^[[:space:]]*(export[[:space:]]+)?$1[[:space:]]*=[[:space:]]*\"?[^\"[:space:]]" "$FILE"; }

# Kalit tekshiruvi: noto'g'ri format — qayta so'raladi
valid() {
  local k=$1 v=$2
  [[ "$v" != *[\"\'\\\$\`[:space:]]* ]] || { echo "bo'sh joy, qo'shtirnoq, \\, \$ yoki \` bo'lmasin"; return 1; }
  case "$k" in
    ANTHROPIC_API_KEY)  [[ "$v" =~ ^sk-ant-[A-Za-z0-9_-]{20,}$ ]] || { echo "sk-ant- bilan boshlanishi kerak"; return 1; } ;;
    TELEGRAM_BOT_TOKEN) [[ "$v" =~ ^[0-9]{5,}:[A-Za-z0-9_-]{30,}$ ]] || { echo "123456:ABC… ko'rinishida bo'lishi kerak"; return 1; } ;;
    ONLINEPBX_DOMAIN)   [[ "$v" =~ ^[a-z0-9][a-z0-9-]{0,62}\.onpbx\.ru$ ]] || { echo "nomi.onpbx.ru ko'rinishida (https:// siz)"; return 1; } ;;
    GROQ_API_KEY)       [[ "$v" =~ ^gsk_[A-Za-z0-9]{20,}$ ]] || { echo "gsk_ bilan boshlanishi kerak"; return 1; } ;;
    *)                  [ ${#v} -ge 8 ] || { echo "juda qisqa"; return 1; } ;;
  esac
}

KEYS=(ANTHROPIC_API_KEY MOHIR_API_KEY GROQ_API_KEY ONLINEPBX_DOMAIN ONLINEPBX_API_KEY TELEGRAM_BOT_TOKEN)
LABEL=(
  "Claude (console.anthropic.com → API Keys)"
  "UzbekVoiceAI STT (uzbekvoice.ai)"
  "Groq — zaxira STT, ixtiyoriy (console.groq.com)"
  "onlinePBX domeni (masalan insof.onpbx.ru)"
  "onlinePBX API kaliti"
  "Telegram bot tokeni (@BotFather)"
)
SECRET=(1 1 1 0 1 1)

VAL=()      # kiritilgan qiymat, KEYS bilan bir xil tartibda ("" — o'zgarmaydi, "-" — o'chirish)
changed=0
echo
echo "Korxona: $SLUG · fayl: $FILE"
echo "Enter — o'zgartirmaslik, «-» — o'chirish."
echo
for i in "${!KEYS[@]}"; do
  k=${KEYS[$i]}
  VAL[$i]=""
  state=$(has_key "$k" && echo "bor" || echo "yo'q")
  while true; do
    if [ "${SECRET[$i]}" = 1 ]; then
      read -r -s -p "$k — ${LABEL[$i]} [hozir: $state]: " v; echo
    else
      read -r -p "$k — ${LABEL[$i]} [hozir: $state]: " v
    fi
    v=${v#"${v%%[![:space:]]*}"}; v=${v%"${v##*[![:space:]]}"}
    [ -z "$v" ] && break
    [ "$v" = "-" ] && { VAL[$i]="-"; changed=1; break; }
    if msg=$(valid "$k" "$v"); then VAL[$i]=$v; changed=1; break; fi
    printf '  \033[1;31m%s\033[0m — qayta kiriting (yoki Enter)\n' "$msg"
  done
done

[ $changed = 1 ] || { echo; skip "Hech narsa o'zgarmadi"; exit 0; }

BAK="$FILE.bak-$(date +%Y%m%d-%H%M%S)"
cp -p "$FILE" "$BAK" && chmod 600 "$BAK"
TMP=$(mktemp "$FILE.tmp.XXXXXX")
trap 'rm -f "$TMP"' EXIT

# Eski qatorlarni olib tashlab, yangilarini oxiriga yozish (boshqa qatorlar o'z joyida)
pattern=""
for i in "${!KEYS[@]}"; do [ -n "${VAL[$i]}" ] && pattern="$pattern${pattern:+|}${KEYS[$i]}"; done
grep -vE "^[[:space:]]*(export[[:space:]]+)?($pattern)[[:space:]]*=" "$FILE" > "$TMP" || true
added=0
for i in "${!KEYS[@]}"; do
  k=${KEYS[$i]}
  case "${VAL[$i]}" in ""|-) continue ;; esac
  [ $added -eq 0 ] && { [ -s "$TMP" ] && [ -n "$(tail -c1 "$TMP")" ] && echo >> "$TMP"; echo "# CRM AI agent — scripts/set-ai-keys.sh $(date +%F)" >> "$TMP"; }
  printf '%s="%s"\n' "$k" "${VAL[$i]}" >> "$TMP"
  added=1
done
chmod 600 "$TMP"
mv "$TMP" "$FILE"
trap - EXIT

echo
for i in "${!KEYS[@]}"; do
  case "${VAL[$i]}" in "") ;; -) skip "${KEYS[$i]} o'chirildi" ;; *) ok "${KEYS[$i]} yozildi" ;; esac
done
ok "Zaxira: $BAK"
echo
echo "Kuchga kirishi uchun xizmatni qayta ishga tushiring:"
echo "  sudo systemctl restart insof-erp@$SLUG"
echo "Keyin ERP: CRM → Sozlamalar → Telefoniya → «AI qo'ng'iroq tahlili»ni yoqing."
