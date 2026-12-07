#!/usr/bin/env bash
# Excel -> Hovli (brigada omborlari) tenglash, qisman davr fayli (--oy-jami) - prodda (foydalanuvchi ishga tushiradi).
# 1) skript va Excel serverga /tmp ga; 2) pg_dump zaxira; 3) faqat zaxira muvaffaqiyatli bolsa --yes --expect; 4) qayta dry-run.
set -euo pipefail
cd "$(dirname "$0")/.."
FILE="${1:?Excel fayl manzili}"
EXPECT="${2:?dry-run dagi harakatlar soni}"
scp scripts/excel-hovli-sverka.ts insof:/tmp/excel-hovli-sverka.ts
scp "$FILE" insof:/tmp/excel-hovli-sverka.xlsx
ssh insof "set -euo pipefail
  TS=\$(date +%Y-%m-%d-%H%M)
  URL=\$(grep -E '^DATABASE_URL=' /var/www/insof-erp/tenants/insof.env | head -1 | cut -d= -f2- | tr -d '\"' | sed 's/[?&]schema=[^&]*//')
  pg_dump -Fc \"\$URL\" -f ~/insof-oldin-hovli-sverka-\$TS.dump
  ls -lh ~/insof-oldin-hovli-sverka-\$TS.dump
  cd /var/www/insof-erp/current
  ENV_FILE=/var/www/insof-erp/tenants/insof.env npx tsx /tmp/excel-hovli-sverka.ts --file /tmp/excel-hovli-sverka.xlsx --oy-jami --yes --expect $EXPECT | tail -4
  ENV_FILE=/var/www/insof-erp/tenants/insof.env npx tsx /tmp/excel-hovli-sverka.ts --file /tmp/excel-hovli-sverka.xlsx --oy-jami | grep -E 'Yoziladigan harakatlar|expect'
  rm -f /tmp/excel-hovli-sverka.ts /tmp/excel-hovli-sverka.xlsx"
