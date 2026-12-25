/**
 * QA (C) — Kameralar: «iliq» oqim va joy bo'shatish (`lib/kamera/hub`), uzilish xabari bir marta ketishi (`lib/kamera/watch`),
 * zavod dasturining o'zini yangilashi va yaramagan nusxadan qaytishi (`src/kamera/insof-kamera.mjs`, soxta ERP bilan).
 * Server va ffmpeg kerak emas. Kamera jadvallarini tozalaydi — faqat test bazasida.
 *
 *   DATABASE_URL=postgresql://otabek@localhost:5432/insof_test_kamera npx tsx scripts/qa/c-kamera.ts
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { check, section, done } from "./c-lib";

process.env.TELEGRAM_BOT_TOKEN = "";
if (!/\/insof_test/.test(process.env.DATABASE_URL ?? "")) throw new Error("Faqat insof_test… bazasida");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (f: () => boolean, ms = 15_000) => { const t = Date.now(); while (!f() && Date.now() - t < ms) await sleep(50); return f(); };
const MIN = 60_000;

async function main() {
  const { db } = await import("@/lib/db");
  const { hub, MAX_STREAMS } = await import("@/lib/kamera/hub");
  const { checkCameras } = await import("@/lib/kamera/watch");

  section("1. Iliq oqim");
  hub.touch("ag");
  const streams = async () => (await hub.command("ag", "", new AbortController().signal)).streams;
  const viewer = () => ({ push: () => {}, backlog: () => 0, open: () => {}, end: () => {} });
  const watch = (ref: string) => hub.watch({ agentId: "ag", ref }, { main: false, h264: false }, viewer());
  const leave = watch("r:1") as () => void;
  const sid = (await streams())[0]?.sid;
  leave();
  check("1.1 ko'ruvchi ketgach oqim darhol o'chmaydi", (await streams())[0]?.sid === sid);
  const again = watch("r:1") as () => void;
  check("1.2 qayta ochilganda o'sha oqim", (await streams())[0]?.sid === sid && (await streams()).length === 1);
  again();
  for (let i = 2; i <= MAX_STREAMS; i++) watch(`r:${i}`);
  check("1.3 joy to'lganda iliq oqim yangisiga o'rin beradi", typeof watch("r:90") === "function" && !(await streams()).some((s) => s.sid === sid));
  check("1.4 hammasi ko'rilayotgan bo'lsa — rad etiladi", typeof watch("r:91") === "string");
  hub.drop("ag");

  hub.touch("yz");
  const archive = (from: number) => hub.watch({ agentId: "yz", ref: "r:1" }, { main: true, h264: false, from, to: from + MIN }, viewer());
  const first = archive(1_000) as () => void;
  archive(1_000); archive(2_000);
  const yz = async () => (await hub.command("yz", "", new AbortController().signal)).streams;
  check("1.5 yozuv: har ko'ruvchiga alohida oqim, vaqti dasturga boradi", (await yz()).length === 3 && (await yz()).filter((s) => s.from === 1_000 && s.to === 1_000 + MIN).length === 2);
  check("1.6 yozuv ko'ruvchilari cheklangan", typeof archive(3_000) === "string");
  first();
  check("1.7 yozuv yopilsa darhol to'xtaydi", (await yz()).length === 2);
  hub.drop("yz");
  const { BRANDS } = await import("../../src/kamera/insof-kamera.mjs");
  const dev = { host: "10.0.0.5", user: "a", pass: "p/1", rtspPort: 554 }, t = Date.UTC(2026, 11, 25, 9, 5, 7);
  check("1.8 Hikvision yozuv manzili", BRANDS.hikvision.playback(dev, 3, t, t + MIN) === "rtsp://a:p%2F1@10.0.0.5:554/Streaming/tracks/301?starttime=20261225T090507Z&endtime=20261225T090607Z");
  check("1.9 Dahua yozuv manzili", BRANDS.dahua.playback(dev, 3, t, t + MIN) === "rtsp://a:p%2F1@10.0.0.5:554/cam/playback?channel=3&subtype=0&starttime=2026_12_25_09_05_07&endtime=2026_12_25_09_06_07");

  section("2. Uzilish xabari");
  await db.cameraAgent.deleteMany();
  await db.notification.deleteMany({ where: { type: "CAMERA_STATUS" } });
  const now = Date.now();
  const a = await db.cameraAgent.create({ data: { name: "QA kompyuter", keyHash: `qa-${now}`, lastSeenAt: new Date(now) } });
  for (const n of [1, 2, 3]) await db.camera.create({ data: { agentId: a.id, ref: `x:${n}`, sourceName: `Kamera ${n}` } });
  const director = await db.user.findFirstOrThrow({ where: { role: "DIRECTOR", isActive: true } });
  const seen = new Set<string>();
  const fresh = async () => {
    const l = (await db.notification.findMany({ where: { type: "CAMERA_STATUS" }, orderBy: { createdAt: "asc" } })).filter((n) => !seen.has(n.id));
    l.forEach((n) => seen.add(n.id));
    return l;
  };
  const report = (...on: boolean[]) => { hub.touch(a.id); hub.setOnline(a.id, on.map((online, i) => ({ ref: `x:${i + 1}`, online }))); };
  const at = (min: number) => checkCameras(new Date(now + min * MIN));
  report(true, true, false); await at(0);
  report(false, true, false); await at(1);
  check("2.1 qisqa uzilishda xabar yo'q", (await fresh()).length === 0);
  await at(7);
  let l = await fresh();
  check("2.2 5 daqiqadan keyin xabar: faqat ishlab turgan kamera", l.some((n) => n.userId === director.id) && l.every((n) => n.body === "Kamera 1"), l.map((n) => n.body));
  const others = await db.user.count({ where: { id: { in: l.flatMap((n) => n.userId ?? []) }, role: { notIn: ["DIRECTOR"] } } });
  check("2.3 ruxsati yo'q xodimlarga ketmaydi", others === 0, others);
  await at(60);
  check("2.4 takrorlanmaydi", (await fresh()).length === 0);
  report(true, true, false); await at(61);
  l = await fresh();
  check("2.5 tiklanganda bitta xabar", l.length > 0 && l.every((n) => n.title === "Kamera tiklandi"), l.map((n) => n.title));
  // Dastur uzildi: hub'da bu dastur ko'rinmasin
  (hub as unknown as { agents: Map<string, unknown> }).agents.delete(a.id);
  await at(5);
  check("2.6 kompyuter 12 daqiqagacha uzilsa — jim", (await fresh()).length === 0);
  await at(13); await at(14);
  l = await fresh();
  check("2.7 kompyuter uzildi — bir marta", l.filter((n) => n.userId === director.id).length === 1 && l[0].title === "Kameralar bilan aloqa uzildi", l.map((n) => n.title));
  report(true, true, false); await at(20);
  l = await fresh();
  check("2.8 kompyuter tiklandi", l.length > 0 && l.every((n) => n.title === "Kameralar bilan aloqa tiklandi"), l.map((n) => n.title));
  await db.cameraAgent.deleteMany();
  await db.notification.deleteMany({ where: { type: "CAMERA_STATUS" } });

  section("3. Dastur o'zini yangilaydi");
  const source = readFileSync("src/kamera/insof-kamera.mjs", "utf8");
  const sha = (s: string) => createHash("sha256").update(s).digest("hex");
  let served = source, wrongHash = false, polls = 0, downloads = 0;
  const erp = http.createServer((q, s) => {
    q.resume();
    if (q.url?.includes("/dastur")) { downloads++; return s.end(served); }
    if (q.url?.includes("/buyruq")) {
      polls++;
      return void setTimeout(() => { s.setHeader("Content-Type", "application/json"); s.end(JSON.stringify({ v: "1", report: false, shots: [], streams: [], build: wrongHash ? "0".repeat(64) : sha(served) })); }, 150);
    }
    s.writeHead(204); s.end();
  });
  await new Promise<void>((ok) => erp.listen(0, "127.0.0.1", ok));
  const dir = mkdtempSync(path.join(os.tmpdir(), "insof-kamera-qa-"));
  const app = path.join(dir, "insof-kamera.mjs");
  const start = `${source}\n// eski nusxa`;
  writeFileSync(app, start);
  writeFileSync(path.join(dir, "config.json"), JSON.stringify({ erp: `http://127.0.0.1:${(erp.address() as AddressInfo).port}`, key: "ik_sinov" }));
  wrongHash = true;
  const child = spawn(process.execPath, [app], { env: { ...process.env, INSOF_KAMERA_DIR: dir, INSOF_KAMERA_PORT: "18377", INSOF_KAMERA_SINOV_MS: "6000" }, stdio: "ignore" });
  const current = () => readFileSync(app, "utf8");
  const journal = () => (existsSync(path.join(dir, "jurnal.log")) ? readFileSync(path.join(dir, "jurnal.log"), "utf8") : "");
  try {
    check("3.1 belgisi mos kelmagan fayl o'rnatilmaydi", await until(() => journal().includes("mos kelmadi")) && current() === start);
    child.kill("SIGTERM"); await sleep(700);

    wrongHash = false; downloads = 0;
    const second = spawn(process.execPath, [app], { env: { ...process.env, INSOF_KAMERA_DIR: dir, INSOF_KAMERA_PORT: "18377", INSOF_KAMERA_SINOV_MS: "6000" }, stdio: "ignore" });
    try {
      check("3.2 yangi nusxa o'rnatildi", await until(() => current() === source));
      check("3.3 qayta ishga tushib, sinovdan o'tdi", await until(() => !existsSync(path.join(dir, "sinov.json"))) && current() === source);
      await sleep(800);
      check("3.4 bir xil nusxa qayta yuklanmaydi", downloads === 1, downloads);

      served = `${source}\nif (process.argv.includes("--ish")) process.exit(1);`;
      check("3.5 yiqiladigan nusxa — oldingisi qaytadi", await until(() => existsSync(path.join(dir, "yaroqsiz.json"))) && await until(() => current() === source));
      const before = polls;
      check("3.6 qaytgach ishlashda davom etadi", await until(() => polls > before + 2));
      check("3.7 yaroqsiz nusxa qayta o'rnatilmaydi", downloads === 2 && current() === source, downloads);
    } finally { second.kill("SIGTERM"); }
    await sleep(900);
    const stopped = polls; await sleep(800);
    check("3.8 nazoratchi to'xtasa ishchi ham to'xtaydi", polls === stopped, polls - stopped);
  } finally { child.kill("SIGKILL"); erp.close(); rmSync(dir, { recursive: true, force: true }); }
  await db.$disconnect();
}
main().then(() => done(), (e) => { console.error(e); process.exit(1); });
