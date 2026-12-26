#!/usr/bin/env bash
# Dividentni uch egasiga ajratish va dekabr yozuvlarini togrilash - prodda (foydalanuvchi ishga tushiradi), kod deploy qilingandan keyin.
# Argumentsiz - reja (faqat korish). Yozish: rejadagi amallar soni bilan, masalan: divident-tuzatish-prod.sh 18
# Yozishdan oldin pg_dump zaxira olinadi, u muvaffaqiyatli bolsagina yoziladi.
set -euo pipefail
cd "$(dirname "$0")/.."
N="${1:-}"
case "$N" in *[!0-9]*) echo "Argument: amallar soni (reja chiqargan) yoki bosh"; exit 1 ;; esac
scp -q scripts/divident-tuzatish.ts insof:/tmp/divident-tuzatish.ts
ssh insof "set -euo pipefail
  trap 'rm -f /tmp/divident-tuzatish.ts' EXIT
  export ENV_FILE=/var/www/insof-erp/tenants/insof.env
  cd /var/www/insof-erp/current
  [ -f scripts/divident-tuzatish.ts ] || { echo 'Yangi kod hali deploy qilinmagan'; exit 1; }
  if [ -n '$N' ]; then
    TS=\$(date +%Y-%m-%d-%H%M)
    URL=\$(grep -E '^DATABASE_URL=' \$ENV_FILE | head -1 | cut -d= -f2- | tr -d '\"' | sed 's/[?&]schema=[^&]*//')
    pg_dump -Fc \"\$URL\" -f ~/insof-oldin-divident-\$TS.dump
    ls -lh ~/insof-oldin-divident-\$TS.dump
    npx tsx /tmp/divident-tuzatish.ts --yes --expect $N
  else
    npx tsx /tmp/divident-tuzatish.ts
  fi"
