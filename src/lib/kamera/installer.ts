import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

/** Zavod kompyuterida ishlaydigan dastur matni (npm'siz bitta fayl). */
const SOURCE = path.join(process.cwd(), "src/kamera/insof-kamera.mjs");
export const agentSource = () => readFile(SOURCE);

let build: { mtime: number; hash: string } | null = null;
/** Dastur nusxasining sha256 belgisi (fayl o'zgarmasa qayta hisoblanmaydi). */
export async function agentBuild(): Promise<string> {
  const { mtimeMs } = await stat(SOURCE);
  if (build?.mtime !== mtimeMs) build = { mtime: mtimeMs, hash: createHash("sha256").update(await agentSource()).digest("hex") };
  return build.hash;
}

/** Fayl matniga qo'yiladigan qiymatlar. Kalit va tasvir ochiq tarmoqdan o'tmasin: http faqat shu kompyuterdagi sinov uchun (dastur ham shunday). */
function checkInput(erp: string, key: string) {
  if (!/^(https:\/\/[\w.:-]+|http:\/\/(localhost|127\.0\.0\.1)(:\d+)?)$/.test(erp) || !/^ik_[\w-]+$/.test(key)) throw new Error("O'rnatish fayli uchun manzil noto'g'ri: ERP https:// orqali ochilgan bo'lsin");
}

/**
 * Windows o'rnatish fayli (.cmd): ikki marta bosilsa administrator huquqini so'raydi, Node.js va ffmpeg'ni winget orqali
 * o'rnatadi, dasturni ERP'dan yuklaydi va kompyuter yonganda o'zi ishga tushadigan qiladi. Ichida shu dasturning kaliti bor.
 * Matnlar faqat ASCII va qo'shtirnoqda: konsol kodirovkasi o'zbekcha belgilarni buzmasin, apostrof PowerShell satrini yopmasin.
 */
export function windowsInstaller(erp: string, key: string): string {
  checkInput(erp, key);
  return `@echo off
setlocal
title Insof Kamera
set "INSOF_FILE=%~f0"
net session >nul 2>&1
if errorlevel 1 (
  powershell -NoProfile -Command "Start-Process -FilePath $env:INSOF_FILE -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -Command "$t=[IO.File]::ReadAllText($env:INSOF_FILE); Invoke-Expression $t.Substring($t.LastIndexOf('#INSOF-PS')+9)"
pause
exit /b
#INSOF-PS
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$erp = "${erp}"
$key = "${key}"
$dir = Join-Path $env:ProgramData "InsofKamera"
$task = "Insof Kamera"
function Find-Tool($name) {
  $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + $env:ProgramFiles + "\\WinGet\\Links"
  $c = Get-Command $name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { $c.Source }
}
function Install-Tool($name, $id, $site) {
  Write-Host "$name yuklab olinmoqda (bir necha daqiqa)..."
  if (Get-Command winget -ErrorAction SilentlyContinue) {
    winget install --id $id --exact --source winget --scope machine --silent --accept-package-agreements --accept-source-agreements | Out-Host
  }
  $p = Find-Tool $name
  if (-not $p) { throw "$name avtomatik ornatilmadi. $site saytidan hamma foydalanuvchilar uchun ornating va shu faylni qayta oching." }
  $p
}
function Set-Access {
  & icacls @args | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "$dir papkasini himoyalab bolmadi (icacls $LASTEXITCODE)" }
}
# Papkani oldindan oddiy foydalanuvchi ochib qoygan bolishi mumkin: egaligi olinadi, ruxsatlar noldan qoyiladi
function Protect-Folder {
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  if ((Get-Item -LiteralPath $dir -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "$dir boshqa joyga yonaltirilgan. Uni ochirib, faylni qayta oching." }
  $owner = (Get-Acl -LiteralPath $dir).GetOwner([Security.Principal.SecurityIdentifier]).Value
  takeown /F $dir /A | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "$dir papkasi egaligini olib bolmadi" }
  Set-Access $dir /reset /L /Q
  # Papka faqat tizim, administratorlar va dastur hisobiga ochiq (SID: Windows tili har xil bolishi mumkin)
  Set-Access $dir /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-19:(OI)(CI)M"
  Set-Access $dir /setowner "*S-1-5-32-544" /T /L /Q
  if (Get-ChildItem -LiteralPath $dir -Force) { Set-Access "$dir\\*" /reset /T /L /Q }
  # Qurilmalar va kalitlar (*.enc, kalit.bin) saqlanadi; bajariladigan fayllar qaytadan yuklanadi
  $drop = @("*.mjs", "sinov.json", "yaroqsiz.json", "config.json")
  if ($owner -ne "S-1-5-32-544" -and $owner -ne "S-1-5-18") { $drop += "go2rtc*" }
  Get-ChildItem -Path "$dir\\*" -Include $drop -Force | Remove-Item -Force -Recurse
}
try {
  $node = Find-Tool "node"
  if (-not $node -or [int]((& $node --version).TrimStart("v").Split(".")[0]) -lt 20) { $node = Install-Tool "node" "OpenJS.NodeJS.LTS" "https://nodejs.org" }
  $ffmpeg = Find-Tool "ffmpeg"
  if (-not $ffmpeg) { $ffmpeg = Install-Tool "ffmpeg" "Gyan.FFmpeg" "https://ffmpeg.org" }

  Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
  Protect-Folder
  $app = Join-Path $dir "insof-kamera.mjs"
  Invoke-WebRequest -UseBasicParsing -Uri "$erp/api/kamera/agent/dastur" -Headers @{ Authorization = "Bearer $key" } -OutFile $app
  $json = @{ erp = $erp; key = $key; ffmpeg = $ffmpeg } | ConvertTo-Json
  [IO.File]::WriteAllText((Join-Path $dir "config.json"), $json)

  $action = New-ScheduledTaskAction -Execute $node -Argument ('"' + $app + '"') -WorkingDirectory $dir
  $trigger = New-ScheduledTaskTrigger -AtStartup
  $who = New-ScheduledTaskPrincipal -UserId "S-1-5-19" -LogonType ServiceAccount
  $set = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
  Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Principal $who -Settings $set -Force | Out-Null
  Start-ScheduledTask -TaskName $task
  Start-Sleep -Seconds 4
  Write-Host ""
  Write-Host "Tayyor. Brauzerda sozlash sahifasi ochiladi: http://127.0.0.1:8377" -ForegroundColor Green
  Start-Process "http://127.0.0.1:8377"
} catch {
  Write-Host ""
  Write-Host ("Ornatilmadi: " + $_.Exception.Message) -ForegroundColor Red
}
`.replace(/\r?\n/g, "\r\n");
}

/**
 * macOS o'rnatish fayli (.command, bash 3.2): Node.js va ffmpeg borligini tekshiradi (o'zi o'rnatmaydi), dasturni ERP'dan yuklaydi va
 * LaunchAgent qiladi — foydalanuvchi tizimga kirganda o'zi ishga tushadi, yiqilsa qayta ko'tariladi. sudo kerak emas.
 * Brauzer yuklagan faylda bajarish huquqi bo'lmaydi, shuning uchun u `bash ~/Downloads/<fayl>` bilan ochiladi.
 * Kalit buyruq argumentida ko'rinmaydi (`ps`): curl'ga stdin orqali beriladi. Bash matnida qavsli o'zgaruvchi va teskari qo'shtirnoq yo'q (JS shabloni).
 */
export function macInstaller(erp: string, key: string): string {
  checkInput(erp, key);
  return String.raw`#!/bin/bash
# Insof Kamera - macOS uchun ornatish fayli. Ichida maxfiy kalit bor: boshqalarga yubormang, ornatilgach ochirib tashlang.
set -u
umask 077
PATH=/usr/bin:/bin:/usr/sbin:/sbin
ERP="${erp}"
KEY="${key}"
LABEL="uz.insof.kamera"
DIR="$HOME/InsofKamera"
APP="$DIR/insof-kamera.mjs"
NEW="$DIR/insof-kamera.ornatish.mjs"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

die() { printf '\nOrnatilmadi: %s\n' "$1" >&2; exit 1; }
busy() { nc -z -w 2 127.0.0.1 8377 >/dev/null 2>&1; }

find_node() {
  local n v
  { printf '%s\n' /opt/homebrew/bin/node /usr/local/bin/node
    ls -1 "$HOME/.nvm/versions/node" 2>/dev/null | sort -t. -k1.2,1nr -k2,2nr -k3,3nr | sed "s|^|$HOME/.nvm/versions/node/|; s|$|/bin/node|"
  } | while IFS= read -r n; do
    [ -x "$n" ] || continue
    v="$("$n" --version 2>/dev/null </dev/null | sed -n 's/^v\([0-9][0-9]*\)\..*/\1/p')"
    if [ -n "$v" ] && [ "$v" -ge 20 ]; then printf '%s\n' "$n"; break; fi
  done
}
find_ffmpeg() {
  local f
  for f in /opt/homebrew/bin/ffmpeg /usr/local/bin/ffmpeg; do
    if [ -x "$f" ] && "$f" -version >/dev/null 2>&1 </dev/null; then printf '%s\n' "$f"; return; fi
  done
}

main() {
  [ "$(uname -s)" = "Darwin" ] || die "bu fayl faqat macOS uchun"
  [ "$(id -u)" -ne 0 ] || die "sudo kerak emas - oddiy foydalanuvchi bilan oching"
  # Yol plist va config.json ichiga yoziladi
  case "$HOME" in /*) ;; *) die "uy papkasi topilmadi" ;; esac
  case "$HOME" in *[!A-Za-z0-9/._\ -]*) die "uy papkasi nomida maxsus belgi bor: $HOME" ;; esac

  local node ffmpeg missing="" code i ours=""
  node="$(find_node)"
  ffmpeg="$(find_ffmpeg)"
  [ -n "$node" ] || missing="node"
  [ -n "$ffmpeg" ] || missing="$missing ffmpeg"
  if [ -n "$missing" ]; then
    printf '\nTopilmadi: %s (Node.js 20 yoki yangiroq kerak).\n' "$missing"
    printf 'Avval shu buyruqni bajaring, keyin faylni qayta oching:\n\n  brew install node ffmpeg\n\nHomebrew yoq bolsa: https://brew.sh\n'
    exit 1
  fi
  echo "Node.js: $node"
  echo "ffmpeg:  $ffmpeg"

  launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 && ours=1
  if [ -z "$ours" ] && busy; then
    die "8377-port band: Insof Kamera shu kompyuterda qolda ishga tushirilgan bolishi mumkin. Osha oynada Ctrl+C bosib toxtating va faylni qayta oching. Kim band qilganini korish: lsof -nP -iTCP:8377 -sTCP:LISTEN"
  fi

  mkdir -p "$DIR" "$HOME/Library/LaunchAgents" || die "papka yaratilmadi: $DIR"
  chmod 700 "$DIR" || die "papka huquqi ozgarmadi: $DIR"
  trap 'rm -f "$NEW" "$DIR/config.json.tmp"' EXIT

  echo "Dastur ERP'dan yuklanmoqda..."
  code="$(printf 'header = "Authorization: Bearer %s"\n' "$KEY" | curl -sS --config - --proto '=https,http' --max-time 60 -o "$NEW" -w '%{http_code}' "$ERP/api/kamera/agent/dastur")" || die "ERP bilan aloqa yoq: $ERP"
  case "$code" in
    200) ;;
    401) die "kalit eskirgan yoki kompyuter uzilgan - ERP'dan yangi ornatish faylini oling" ;;
    *) die "ERP javobi: $code" ;;
  esac
  "$node" --check "$NEW" >/dev/null 2>&1 || die "yuklangan dastur ochilmadi - keyinroq qayta urining"

  if [ -n "$ours" ]; then
    echo "Oldingi nusxa toxtatilmoqda..."
    launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1
    for i in 1 2 3 4 5 6 7 8 9 10; do busy || break; sleep 1; done
    busy && die "8377-port hali band. Kompyuterni qayta yoqib, faylni yana oching"
  fi

  # Qoshilgan qurilmalar (qurilmalar.enc, kalit.bin) saqlanib qoladi
  mv -f "$NEW" "$APP" || die "dastur fayli yozilmadi"
  printf '{ "erp": "%s", "key": "%s", "ffmpeg": "%s" }\n' "$ERP" "$KEY" "$ffmpeg" > "$DIR/config.json.tmp" || die "sozlama yozilmadi"
  mv -f "$DIR/config.json.tmp" "$DIR/config.json" || die "sozlama yozilmadi"
  chmod 600 "$DIR/config.json" "$APP"
  : > "$DIR/launchd.log"

  cat > "$PLIST" <<PLIST_END || die "LaunchAgent yozilmadi"
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>$node</string><string>$APP</string></array>
  <key>WorkingDirectory</key><string>$DIR</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>Umask</key><integer>63</integer>
  <key>StandardOutPath</key><string>$DIR/launchd.log</string>
  <key>StandardErrorPath</key><string>$DIR/launchd.log</string>
</dict>
</plist>
PLIST_END
  chmod 644 "$PLIST"
  plutil -lint "$PLIST" >/dev/null || die "LaunchAgent fayli notogri: $PLIST"

  launchctl enable "$DOMAIN/$LABEL" >/dev/null 2>&1
  # bootout tugashi bir oz kechikishi mumkin - bir necha marta uriniladi
  for i in 1 2 3 4 5; do
    launchctl bootstrap "$DOMAIN" "$PLIST" 2>/dev/null && break
    [ "$i" -lt 5 ] || die "dastur ishga tushmadi (launchctl). Mac ekranida tizimga kirgan holda qayta oching"
    sleep 2
  done
  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do busy && break; sleep 1; done
  busy || die "dastur javob bermadi. Jurnal: $DIR/launchd.log"

  cat <<TEXT_END

Tayyor. Dastur ishlayapti va tizimga kirganda ozi ishga tushadi.

1. MUHIM: macOS "node" uchun lokal tarmoqqa ruxsat sorasa - Allow bosing. Sorov chiqmasa yoki rad etilgan bolsa:
   System Settings > Privacy & Security > Local Network > node (va ffmpeg) ni yoqing. Ruxsatsiz kamera topilmaydi.
2. Mac uxlab qolmasin: uxlasa yoki foydalanuvchi tizimdan chiqsa, kameralar ERP'da korinmaydi.
3. Davomi ERP'da: $ERP/kameralar/ulash (zaxira sahifa: http://127.0.0.1:8377)
4. Shu ornatish faylini ochirib tashlang - ichida maxfiy kalit bor.
TEXT_END
  open "$ERP/kameralar/ulash" >/dev/null 2>&1
  return 0
}
main
`;
}
