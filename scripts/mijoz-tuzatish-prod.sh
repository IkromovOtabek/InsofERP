#!/usr/bin/env bash
# Mijozlar malumotini royxat (JSON) boyicha tuzatish - prodda (foydalanuvchi ishga tushiradi).
# Reja (faqat korish): mijoz-tuzatish-prod.sh royxat.json
# Yozish: mijoz-tuzatish-prod.sh royxat.json <amallar soni>. Uchinchi argument "hammasi" - tasdiq kutayotgan guruhlar ham.
# Yozishdan oldin pg_dump zaxira olinadi, u muvaffaqiyatli bolsagina yoziladi.
set -euo pipefail
JSON="${1:-}"; N="${2:-}"; ALL=""
[ -f "$JSON" ] || { echo "Royxat fayli topilmadi: $JSON"; exit 1; }
JSON="$(cd "$(dirname "$JSON")" && pwd)/$(basename "$JSON")"
cd "$(dirname "$0")/.."
for a in "${@:2}"; do [ "$a" = hammasi ] && ALL="--hammasi"; done
[ "$N" = hammasi ] && N=""
case "$N" in *[!0-9]*) echo "Ikkinchi argument: amallar soni (reja chiqargan)"; exit 1 ;; esac
D=$(ssh insof 'mktemp -d /tmp/mijoz-tuzatish.XXXXXX')
scp -q scripts/mijoz-tuzatish.ts "insof:$D/mijoz-tuzatish.ts"
scp -q "$JSON" "insof:$D/royxat.json"
ssh insof "set -euo pipefail
  trap 'rm -rf $D' EXIT
  export ENV_FILE=/var/www/insof-erp/tenants/insof.env
  cd /var/www/insof-erp/current
  if [ -n '$N' ]; then
    TS=\$(date +%Y-%m-%d-%H%M)
    URL=\$(grep -E '^DATABASE_URL=' \$ENV_FILE | head -1 | cut -d= -f2- | tr -d '\"' | sed 's/[?&]schema=[^&]*//')
    pg_dump -Fc \"\$URL\" -f ~/insof-oldin-mijoz-\$TS.dump
    ls -lh ~/insof-oldin-mijoz-\$TS.dump
    npx tsx $D/mijoz-tuzatish.ts $D/royxat.json --yes --expect $N $ALL
  else
    npx tsx $D/mijoz-tuzatish.ts $D/royxat.json $ALL
  fi"
