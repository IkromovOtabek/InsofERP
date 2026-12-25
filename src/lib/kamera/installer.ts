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

/**
 * Windows o'rnatish fayli (.cmd): ikki marta bosilsa administrator huquqini so'raydi, Node.js va ffmpeg'ni winget orqali
 * o'rnatadi, dasturni ERP'dan yuklaydi va kompyuter yonganda o'zi ishga tushadigan qiladi. Ichida shu dasturning kaliti bor.
 * Matnlar faqat ASCII va qo'shtirnoqda: konsol kodirovkasi o'zbekcha belgilarni buzmasin, apostrof PowerShell satrini yopmasin.
 */
export function windowsInstaller(erp: string, key: string): string {
  if (!/^https?:\/\/[\w.:-]+$/.test(erp) || !/^ik_[\w-]+$/.test(key)) throw new Error("O'rnatish fayli uchun manzil noto'g'ri");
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
try {
  $node = Find-Tool "node"
  if (-not $node -or [int]((& $node --version).TrimStart("v").Split(".")[0]) -lt 20) { $node = Install-Tool "node" "OpenJS.NodeJS.LTS" "https://nodejs.org" }
  $ffmpeg = Find-Tool "ffmpeg"
  if (-not $ffmpeg) { $ffmpeg = Install-Tool "ffmpeg" "Gyan.FFmpeg" "https://ffmpeg.org" }

  Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  # Papka faqat tizim, administratorlar va dastur hisobiga ochiq (SID: Windows tili har xil bolishi mumkin)
  icacls $dir /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" "*S-1-5-19:(OI)(CI)M" | Out-Null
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
