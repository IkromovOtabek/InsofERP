#!/usr/bin/env bash
# Realizatsiya takror kartalarini asl kartaga birlashtirish - prodda (foydalanuvchi ishga tushiradi).
# 1) skript serverga /tmp ga; 2) pg_dump zaxira; 3) faqat zaxira muvaffaqiyatli bolsa --yes --expect; 4) qayta dry-run.
set -euo pipefail
cd "$(dirname "$0")/.."
EXPECT="${1:?dry-run dagi son}"
scp scripts/realizatsiya-takror-birlashtirish.ts insof:/tmp/realizatsiya-takror-birlashtirish.ts
ssh insof "set -euo pipefail
  TS=\$(date +%Y-%m-%d-%H%M)
  URL=\$(grep -E '^DATABASE_URL=' /var/www/insof-erp/tenants/insof.env | head -1 | cut -d= -f2- | tr -d '\"' | sed 's/[?&]schema=[^&]*//')
  pg_dump -Fc \"\$URL\" -f ~/insof-oldin-takror-karta-\$TS.dump
  ls -lh ~/insof-oldin-takror-karta-\$TS.dump
  cd /var/www/insof-erp/current
  ENV_FILE=/var/www/insof-erp/tenants/insof.env npx tsx /tmp/realizatsiya-takror-birlashtirish.ts --yes --expect $EXPECT
  ENV_FILE=/var/www/insof-erp/tenants/insof.env npx tsx /tmp/realizatsiya-takror-birlashtirish.ts | head -3
  rm -f /tmp/realizatsiya-takror-birlashtirish.ts"
