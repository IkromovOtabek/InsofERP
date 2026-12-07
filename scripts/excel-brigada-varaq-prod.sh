#!/usr/bin/env bash
# Excel → Ish haqi brigada varaqlari (noyabr, butun oy Excel bo'yicha) — prodda (foydalanuvchi o'zi ishga tushiradi).
# 1) skript va Excel serverga /tmp ga; 2) pg_dump zaxira; 3) faqat zaxira muvaffaqiyatli bo'lsa — --yes --expect; 4) qayta dry-run.
set -euo pipefail
cd "$(dirname "$0")/.."
FILE="${1:?Excel fayl manzili}"
MONTH="${2:-2026-11}"
EXPECT="${3:?dry-run dagi katak soni}"
scp scripts/excel-brigada-varaq.ts insof:/tmp/excel-brigada-varaq.ts
scp "$FILE" insof:/tmp/excel-brigada-varaq.xlsx
ssh insof "set -euo pipefail
  TS=\$(date +%Y-%m-%d-%H%M)
  URL=\$(grep -E '^DATABASE_URL=' /var/www/insof-erp/tenants/insof.env | head -1 | cut -d= -f2- | tr -d '\"' | sed 's/[?&]schema=[^&]*//')
  pg_dump -Fc \"\$URL\" -f ~/insof-oldin-brigada-varaq-\$TS.dump
  ls -lh ~/insof-oldin-brigada-varaq-\$TS.dump
  cd /var/www/insof-erp/current
  ENV_FILE=/var/www/insof-erp/tenants/insof.env npx tsx /tmp/excel-brigada-varaq.ts --file /tmp/excel-brigada-varaq.xlsx --oy $MONTH --oy-jami --yes --expect $EXPECT
  ENV_FILE=/var/www/insof-erp/tenants/insof.env npx tsx /tmp/excel-brigada-varaq.ts --file /tmp/excel-brigada-varaq.xlsx --oy $MONTH --oy-jami | grep -v '^Narx:'
  rm -f /tmp/excel-brigada-varaq.ts /tmp/excel-brigada-varaq.xlsx"
