#!/usr/bin/env bash
# Beton markalari - prodda (foydalanuvchi ishga tushiradi). Argument: reja | nom | otkazish
# reja - faqat korish; nom / otkazish - avval pg_dump zaxira, faqat u muvaffaqiyatli bolsa yozadi, keyin rejani qayta chiqaradi.
set -euo pipefail
cd "$(dirname "$0")/.."
STEP="${1:-reja}"
case "$STEP" in reja|nom|otkazish) ;; *) echo "Argument: reja | nom | otkazish"; exit 1 ;; esac
scp -q scripts/beton-markalar.ts insof:/tmp/beton-markalar.ts
ssh insof "set -euo pipefail
  trap 'rm -f /tmp/beton-markalar.ts' EXIT
  export ENV_FILE=/var/www/insof-erp/tenants/insof.env
  cd /var/www/insof-erp/current
  if [ $STEP != reja ]; then
    TS=\$(date +%Y-%m-%d-%H%M)
    URL=\$(grep -E '^DATABASE_URL=' \$ENV_FILE | head -1 | cut -d= -f2- | tr -d '\"' | sed 's/[?&]schema=[^&]*//')
    pg_dump -Fc \"\$URL\" -f ~/insof-oldin-beton-$STEP-\$TS.dump
    ls -lh ~/insof-oldin-beton-$STEP-\$TS.dump
    npx tsx /tmp/beton-markalar.ts --$STEP --yes
  fi
  npx tsx /tmp/beton-markalar.ts"
