#!/usr/bin/env bash
# K-2026-00460: 17,648 t qatorni ARMATURA F12 dan F14 ga otkazish - prodda (foydalanuvchi ishga tushiradi).
# Reja (faqat korish): kirim-mahsulot-almashtirish-prod.sh
# Yozish: kirim-mahsulot-almashtirish-prod.sh yoz
# Yozishdan oldin pg_dump zaxira olinadi, u muvaffaqiyatli bolsagina yoziladi.
set -euo pipefail
N="${1:-}"
case "$N" in ""|yoz) ;; *) echo "Argument: yoz yoki bosh"; exit 1 ;; esac
cd "$(dirname "$0")/.."
D=$(ssh insof 'mktemp -d /tmp/kirim-mahsulot.XXXXXX')
scp -q scripts/kirim-mahsulot-almashtirish.ts "insof:$D/x.ts"
ssh insof "set -euo pipefail
  trap 'rm -rf $D' EXIT
  export ENV_FILE=/var/www/insof-erp/tenants/insof.env
  cd /var/www/insof-erp/current
  if [ -n '$N' ]; then
    TS=\$(date +%Y-%m-%d-%H%M)
    URL=\$(grep -E '^DATABASE_URL=' \$ENV_FILE | head -1 | cut -d= -f2- | tr -d '\"' | sed 's/[?&]schema=[^&]*//')
    pg_dump -Fc \"\$URL\" -f ~/insof-oldin-kirim-mahsulot-\$TS.dump
    ls -lh ~/insof-oldin-kirim-mahsulot-\$TS.dump
    npx tsx $D/x.ts --yes
  else
    npx tsx $D/x.ts
  fi"
