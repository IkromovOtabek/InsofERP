#!/usr/bin/env bash
# Oluvchilarni brigada, BRU va transportga ulash - prodda (foydalanuvchi ishga tushiradi), kod deploy qilingandan keyin.
# Argumentsiz - reja (faqat korish). Yozish: rejadagi yozuvlar soni bilan, masalan: oluvchilarni-ulash-prod.sh 169
# Yozishdan oldin pg_dump zaxira olinadi, u muvaffaqiyatli bolsagina yoziladi.
set -euo pipefail
cd "$(dirname "$0")/.."
N="${1:-}"
case "$N" in *[!0-9]*) echo "Argument: yozuvlar soni (reja chiqargan) yoki bosh"; exit 1 ;; esac
scp -q scripts/oluvchilarni-ulash.ts insof:/tmp/oluvchilarni-ulash.ts
ssh insof "set -euo pipefail
  trap 'rm -f /tmp/oluvchilarni-ulash.ts' EXIT
  export ENV_FILE=/var/www/insof-erp/tenants/insof.env
  cd /var/www/insof-erp/current
  [ -f scripts/oluvchilarni-ulash.ts ] || { echo 'Yangi kod hali deploy qilinmagan'; exit 1; }
  if [ -n '$N' ]; then
    TS=\$(date +%Y-%m-%d-%H%M)
    URL=\$(grep -E '^DATABASE_URL=' \$ENV_FILE | head -1 | cut -d= -f2- | tr -d '\"' | sed 's/[?&]schema=[^&]*//')
    pg_dump -Fc \"\$URL\" -f ~/insof-oldin-oluvchi-\$TS.dump
    ls -lh ~/insof-oldin-oluvchi-\$TS.dump
    npx tsx /tmp/oluvchilarni-ulash.ts --yes --expect $N
  else
    npx tsx /tmp/oluvchilarni-ulash.ts
  fi"
