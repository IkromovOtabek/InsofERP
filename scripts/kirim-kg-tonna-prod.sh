#!/usr/bin/env bash
# Uch armatura kirimida kg yozilgan miqdorni tonnaga otkazish - prodda (foydalanuvchi ishga tushiradi).
# Reja (faqat korish): kirim-kg-tonna-prod.sh
# Yozish: kirim-kg-tonna-prod.sh 8   (reja chiqargan qatorlar soni)
# Yozishdan oldin pg_dump zaxira olinadi, u muvaffaqiyatli bolsagina yoziladi.
set -euo pipefail
N="${1:-}"
case "$N" in *[!0-9]*) echo "Argument: qatorlar soni (reja chiqargan)"; exit 1 ;; esac
cd "$(dirname "$0")/.."
D=$(ssh insof 'mktemp -d /tmp/kirim-kg-tonna.XXXXXX')
scp -q scripts/kirim-kg-tonna.ts "insof:$D/kirim-kg-tonna.ts"
ssh insof "set -euo pipefail
  trap 'rm -rf $D' EXIT
  export ENV_FILE=/var/www/insof-erp/tenants/insof.env
  cd /var/www/insof-erp/current
  if [ -n '$N' ]; then
    TS=\$(date +%Y-%m-%d-%H%M)
    URL=\$(grep -E '^DATABASE_URL=' \$ENV_FILE | head -1 | cut -d= -f2- | tr -d '\"' | sed 's/[?&]schema=[^&]*//')
    pg_dump -Fc \"\$URL\" -f ~/insof-oldin-kg-tonna-\$TS.dump
    ls -lh ~/insof-oldin-kg-tonna-\$TS.dump
    npx tsx $D/kirim-kg-tonna.ts --yes --expect $N
  else
    npx tsx $D/kirim-kg-tonna.ts
  fi"
