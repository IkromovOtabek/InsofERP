#!/bin/bash
# go2rtc'ni (ixtiyoriy) kamera dasturi papkasiga o'rnatadi — faqat macOS, dastur turgan kompyuterda:
#   bash scripts/kamera/go2rtc-ornatish.sh            # papka: ~/InsofKamera
#   INSOF_KAMERA_DIR=/yo'l bash scripts/kamera/go2rtc-ornatish.sh
#
# Hikvision, Dahua va ONVIF uchun SHART EMAS: dastur kameraga ffmpeg bilan to'g'ridan-to'g'ri ulanadi.
# Manba — faqat rasmiy reliz (github.com/AlexxIT/go2rtc). Arxiv sha256 belgisi ikki joy bilan solishtiriladi: shu yerda
# qotirilgan qiymat va GitHub reliz ma'lumotidagi `digest`. Versiyani ko'targanda VERSION va ikkala SHA birga yangilanadi.
# Mavjud binar va go2rtc.yaml almashtirilmaydi. go2rtc'ni kamera dasturining o'zi ishga tushiradi, bu skript — yo'q.
set -euo pipefail
umask 077

VERSION="v1.11.0"
SHA_ARM64="9f05e7997efe15305b4287894925d0c422a3b98b685f741be711f265d509dbaf"
SHA_AMD64="b9103d0c3e1f95c08a6284dc37814acc7145460665f1876f6cf898f2b6ec9e89"
DIR="${INSOF_KAMERA_DIR:-$HOME/InsofKamera}"
BIN="$DIR/go2rtc"
CONF="$DIR/go2rtc.yaml"

die() { printf 'XATO: %s\n' "$1" >&2; exit 1; }

# GitHub reliz ma'lumotidan (JSON fayl) shu nomli arxivning sha256 belgisi
digest_of() {
  local i=0 n
  while n="$(plutil -extract "assets.$i.name" raw -o - "$1" 2>/dev/null)"; do
    if [ "$n" = "$2" ]; then plutil -extract "assets.$i.digest" raw -o - "$1" 2>/dev/null | sed 's/^sha256://'; return; fi
    i=$((i + 1))
  done
}

main() {
  [ "$(uname -s)" = "Darwin" ] || die "bu skript faqat macOS uchun"
  [ "$(id -u)" -ne 0 ] || die "sudo kerak emas"
  local arch sha name real tmp
  case "$(uname -m)" in
    arm64) arch=arm64; sha="$SHA_ARM64" ;;
    x86_64) arch=amd64; sha="$SHA_AMD64" ;;
    *) die "protsessor turi qo'llanmaydi: $(uname -m)" ;;
  esac
  [ -f "$DIR/config.json" ] || die "$DIR da kamera dasturi yo'q — avval uni ERP'dan o'rnating"

  if [ -e "$BIN" ] || [ -L "$BIN" ]; then
    echo "go2rtc allaqachon bor, almashtirilmadi: $BIN"
  else
    name="go2rtc_darwin_$arch.tar.gz"
    tmp="$(mktemp -d "$DIR/.go2rtc.XXXXXX")"
    # shellcheck disable=SC2064
    trap "rm -rf '$tmp'" EXIT
    curl -fsSL --proto '=https' --proto-redir '=https' --max-time 30 -o "$tmp/reliz.json" \
      "https://api.github.com/repos/AlexxIT/go2rtc/releases/tags/$VERSION" || die "GitHub reliz ma'lumoti olinmadi"
    real="$(digest_of "$tmp/reliz.json" "$name")"
    [ "$real" = "$sha" ] || die "GitHub'dagi belgi skriptdagidan farq qiladi ($name: ${real:-topilmadi}) — o'rnatilmadi"
    echo "go2rtc $VERSION ($arch) yuklanmoqda..."
    curl -fsSL --proto '=https' --proto-redir '=https' --max-time 300 -o "$tmp/$name" \
      "https://github.com/AlexxIT/go2rtc/releases/download/$VERSION/$name" || die "arxiv yuklanmadi"
    real="$(shasum -a 256 "$tmp/$name" | cut -d' ' -f1)"
    [ "$real" = "$sha" ] || die "yuklangan arxiv belgisi mos kelmadi — o'rnatilmadi"
    # Arxivdan faqat kutilgan bitta fayl olinadi
    tar -xzf "$tmp/$name" -C "$tmp" "go2rtc_darwin_$arch" || die "arxiv ichida kutilgan fayl yo'q"
    if [ ! -f "$tmp/go2rtc_darwin_$arch" ] || [ -L "$tmp/go2rtc_darwin_$arch" ]; then die "arxiv ichidagi fayl kutilgandek emas"; fi
    chmod 700 "$tmp/go2rtc_darwin_$arch"
    mv -n "$tmp/go2rtc_darwin_$arch" "$BIN"
    echo "O'rnatildi: $BIN"
  fi
  if xattr -p com.apple.quarantine "$BIN" >/dev/null 2>&1; then
    echo "DIQQAT: faylda macOS karantin belgisi bor (brauzer orqali yuklangan) — tizim uni ochmasligi mumkin."
    echo "        Faylni o'chirib, shu skriptni qayta ishga tushiring: rasmiy nusxa belgisi tekshirilib o'rnatiladi."
  fi

  if [ -e "$CONF" ] || [ -L "$CONF" ]; then
    echo "Sozlama allaqachon bor, almashtirilmadi: $CONF"
    echo "Tekshiring: api va rtsp faqat 127.0.0.1 da, webrtc va srtp listen bo'sh bo'lsin."
  else
    cat > "$CONF" <<'YAML'
# Insof Kamera uchun go2rtc sozlamasi. Faylda kamera paroli ochiq turadi: boshqalarga yubormang, Git'ga qo'shmang.
# DIQQAT: go2rtc API'sida login yo'q. 127.0.0.1 ni boshqa manzilga almashtirmang, routerda port ochmang.
app:
  modules: [api, rtsp]   # exec, echo, expr, ffmpeg (buyruq bajaradigan) va ngrok, webrtc, homekit modullari yuklanmaydi
api:
  listen: "127.0.0.1:1984"
rtsp:
  listen: "127.0.0.1:8554"
webrtc:
  listen: ""
srtp:
  listen: ""
# Oqim nomi: lotin harflari, raqam, - va _. Paroldagi maxsus belgilar URL ko'rinishida yoziladi (@ → %40).
# streams:
#   darvoza: "rtsp://FOYDALANUVCHI:PAROL@192.168.1.70:554/STREAM_PATH"
streams: {}
YAML
    chmod 600 "$CONF"
    echo "Sozlama yaratildi: $CONF"
  fi
  echo "Keyingi qadam: go2rtc.yaml ga oqimlarni yozing va kamera dasturini qayta ishga tushiring."
}
main "$@"
