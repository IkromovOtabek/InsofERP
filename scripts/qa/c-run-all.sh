#!/bin/bash
# QA (C): mobil API va integratsiyalar — barcha testlar (server 3203 da ishlab turgan bo'lishi kerak: c-rebuild.sh).
#   QA_SERVER_LOG=/tmp/c-server.log bash scripts/qa/c-run-all.sh
# Geofence "yoqilgan" rejimi alohida: server MOBILE_SITE_COORDS_REQUIRED=true bilan, keyin
#   QA_GEOFENCE=on npx tsx scripts/qa/c-mobile-scope.ts
# Yuz skaneri challenge'i majburiy rejimi: server MOBILE_FACE_NONCE_REQUIRED=true bilan, keyin
#   QA_FACE_NONCE=on npx tsx scripts/qa/c-face.ts   (run-all.sh da "geo" to'plami ichida)
# Jonlilik majburiy rejimi: server MOBILE_FACE_LIVENESS_REQUIRED=true bilan, keyin
#   QA_FACE_LIVENESS=on npx tsx scripts/qa/c-liveness.ts   (run-all.sh da "geo" ichida, alohida server)
cd "$(dirname "$0")/../.."
fail=0
for t in c-no-sms c-mobile-auth c-mobile-roles c-mobile-scope c-mobile-money c-mobile-cash c-integrations c-face c-face-adapt c-gps c-liveness c-face-kiosk c-smm c-amocrm c-flow c-rent c-mobile-arenda c-arenda-host c-moliya c-kalendar c-tannarx c-kpi c-nazorat c-health c-farqlar c-brigada-ombor c-ttn-sklad c-brig-sheet c-onec c-remont c-api c-kamera; do
  echo "════════ $t"
  npx tsx "scripts/qa/$t.ts" || fail=1
done
echo "════════ kamera-media"
node --test scripts/qa/kamera-media.test.mjs || fail=1
exit $fail
