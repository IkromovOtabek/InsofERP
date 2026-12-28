/**
 * Kamera testlari uchun umumiy yordamchilar: sun'iy registrator, haqiqiy «Insof Kamera» jarayoni (vaqtinchalik papkada),
 * soxta ERP va brauzerdagi kabi parol shifrlash. Hammasi faqat 127.0.0.1 da; `qidir` (tarmoqni aylanib chiqish) bu yerda
 * ATAYLAB yo'q — testlar zavod/ofisdagi haqiqiy qurilmalarga so'rov yubormasin.
 */
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const AGENT = path.resolve(HERE, "../../src/kamera/insof-kamera.mjs");
export const PASS = { sinov: "sinov12345", korish: "korish12345", qulf: "qulf12345", maxsus: "p@ss:/#?%&+ ы" };

/** Test yarmida to'xtatilsa ham sun'iy qurilma va dastur yetim qolmasin */
const kids = new Set();
const own = (p) => { kids.add(p); p.once("exit", () => kids.delete(p)); return p; };
process.on("exit", () => { for (const p of kids) p.kill("SIGTERM"); });
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => process.exit(1));

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Shart bajarilguncha kutadi; oxirgi qiymatni qaytaradi */
export async function until(f, ms = 15_000, step = 100) {
  const t = Date.now();
  for (;;) {
    const v = await f();
    if (v || Date.now() - t > ms) return v;
    await sleep(step);
  }
}
export const freePort = () => new Promise((ok, fail) => {
  const s = net.createServer();
  s.on("error", fail);
  s.listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); });
});

/** @param {"nvr"|"nvr10"|"kamera"|"basic"} mode */
export async function startNvr(mode, ports = []) {
  const port = ports[0] ?? await freePort(), rtspPort = ports[1] ?? await freePort();
  const p = own(spawn(process.execPath, [path.join(HERE, "kamera-nvr.mjs"), String(port), String(rtspPort), mode], { stdio: ["ignore", "pipe", "inherit"] }));
  await new Promise((ok, fail) => { p.stdout.once("data", ok); p.once("exit", (c) => fail(new Error(`Sun'iy qurilma ko'tarilmadi (${c})`))); });
  return {
    host: "127.0.0.1", port, rtspPort,
    /** Boshqaruv manzili: get("sessiya"), get("kanal?ch=1&online=0") */
    get: async (q) => (await fetch(`http://127.0.0.1:${port}/__${q}`)).text(),
    stop: () => { p.kill("SIGTERM"); },
  };
}

/** Haqiqiy dastur — ishchi jarayonning o'zi (`--ish`): xotira va ffmpeg bolalari shu PID bo'yicha o'lchanadi. */
export async function startAgent({ erp, key, loopback = true, dir = mkdtempSync(path.join(os.tmpdir(), "insof-kamera-qa-")), source = AGENT, port = 0 }) {
  const app = path.join(dir, "insof-kamera.mjs");
  port ||= await freePort();
  if (source !== app) copyFileSync(source, app);
  writeFileSync(path.join(dir, "config.json"), JSON.stringify({ erp, key }));
  const env = { ...process.env, INSOF_KAMERA_DIR: dir, INSOF_KAMERA_PORT: String(port) };
  delete env.INSOF_KAMERA_SINOV_HOST;
  if (loopback) env.INSOF_KAMERA_SINOV_HOST = "127.0.0.1";
  const p = own(spawn(process.execPath, [app, "--ish"], { env, stdio: "ignore" }));
  const ps = (what) => spawnSync("ps", ["-o", `${what}=`, "-p", String(p.pid)], { encoding: "utf8" }).stdout.trim();
  return {
    dir, port, pid: p.pid,
    journal: () => (existsSync(path.join(dir, "jurnal.log")) ? readFileSync(path.join(dir, "jurnal.log"), "utf8") : ""),
    /** Papkadagi hamma fayl (dastur kodi va config'dan tashqari) — parol qidirish uchun */
    files: () => readdirSync(dir).filter((f) => !f.endsWith(".mjs") && f !== "config.json").map((f) => ({ name: f, text: readFileSync(path.join(dir, f)).toString("latin1") })),
    children: () => spawnSync("pgrep", ["-P", String(p.pid)], { encoding: "utf8" }).stdout.split("\n").filter(Boolean).length,
    rssMb: () => Number(ps("rss")) / 1024,
    /** Sarflangan protsessor vaqti, soniya (ps: [[kun-]soat:]daqiqa:soniya) */
    cpu: () => ps("time").split(/[-:]/).reduce((s, x) => s * 60 + Number(x), 0),
    stop: async () => { if (p.exitCode === null && p.signalCode === null) { p.kill("SIGTERM"); await new Promise((r) => p.once("exit", r)); } },
    clean: () => rmSync(dir, { recursive: true, force: true }),
  };
}

/** Brauzer kabi: dastur ochiq kaliti bilan RSA-OAEP (SHA-256), manzilga bog'langan label bilan. `bind` — label uchun boshqa qiymatlar. */
export async function seal(publicKey, plain, target, bind = {}) {
  const t = { ...target, ...bind };
  const key = await crypto.subtle.importKey("spki", Buffer.from(publicKey, "base64"), { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
  const label = new TextEncoder().encode(`insof1|${t.host}|${t.port}|${t.https ? 1 : 0}|${t.kind}|${t.at}`);
  return Buffer.from(await crypto.subtle.encrypt({ name: "RSA-OAEP", label }, key, new TextEncoder().encode(JSON.stringify(plain)))).toString("base64");
}

/** Dastur gaplashadigan eng kichik ERP: vazifa beradi, natija, holat va oqim bo'laklarini yig'adi. */
export async function fakeErp() {
  const erp = { reports: [], results: [], streams: [], fragments: new Map(), errors: new Map(), auth: new Set() };
  let v = 1, n = 0;
  const tasks = new Map(), waiters = new Set();
  const bump = () => { v++; for (const w of [...waiters]) w(); };
  const server = http.createServer(async (q, s) => {
    const u = new URL(q.url, "http://127.0.0.1"), parts = [];
    try { for await (const c of q) parts.push(c); } catch { return; }
    const body = Buffer.concat(parts), json = (d) => { s.setHeader("Content-Type", "application/json"); s.end(JSON.stringify(d)); };
    erp.auth.add(q.headers.authorization);
    const p = u.pathname.replace("/api/kamera/agent/", "");
    if (p === "buyruq") {
      if (u.searchParams.get("v") === String(v)) await new Promise((r) => { const done = () => { clearTimeout(t); waiters.delete(done); r(); }; const t = setTimeout(done, 2_000); waiters.add(done); q.socket.once("close", done); });
      return json({ v: String(v), report: !erp.reports.length, shots: [], streams: erp.streams, tasks: [...tasks.values()].map(({ id, type, data }) => ({ id, type, data })) });
    }
    if (p === "holat") erp.reports.push(JSON.parse(body.toString("utf8")));
    if (p === "natija") {
      const id = u.searchParams.get("id"), t = tasks.get(id);
      erp.results.push(body.toString("utf8"));
      if (t) {
        t.done(JSON.parse(body.toString("utf8")));
        if (t.again-- > 0) bump(); else tasks.delete(id);
      }
    }
    if (p === "oqim") {
      const sid = u.searchParams.get("sid"), error = u.searchParams.get("xato");
      if (!erp.streams.some((x) => x.sid === sid)) { s.writeHead(410); return s.end(); }
      if (error) erp.errors.set(sid, error);
      else erp.fragments.set(sid, [...(erp.fragments.get(sid) ?? []), { kind: u.searchParams.get("tur"), codec: q.headers["x-codec"], data: body, at: Date.now() }]);
    }
    s.writeHead(204); s.end();
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return Object.assign(erp, {
    url: `http://127.0.0.1:${server.address().port}`,
    publicKey: () => erp.reports.at(-1)?.publicKey,
    /** Vazifa berib javobini kutadi: `{ ok }` yoki `{ error, code }`. Javob kelmasa — test yiqiladi (rad etilgan deb o'tib ketmasin). */
    call: (type, data, { ms = 20_000, again = 0 } = {}) => new Promise((ok, fail) => {
      const version = erp.reports.at(-1)?.version ?? "yo'q";
      if (version.localeCompare("1.4.0", "en", { numeric: true }) < 0) return fail(new Error(`Dastur ${version} vazifalarni bajarmaydi (1.4.0 kerak)`));
      const id = `v${++n}`, t = setTimeout(() => { tasks.delete(id); fail(new Error(`${type}: ${ms} ms da javob kelmadi`)); }, ms);
      tasks.set(id, { id, type, data, again, done: (r) => { clearTimeout(t); ok(r); } });
      bump();
    }),
    watch: (s) => { const sid = `s${++n}`; erp.streams.push({ sid, main: false, h264: false, ...s }); bump(); return sid; },
    leave: (sid) => { erp.streams = erp.streams.filter((x) => x.sid !== sid); bump(); },
    close: () => { server.closeAllConnections(); server.close(); },
  });
}

/** fMP4 ni ffprobe bilan ochish: oqimlar va kadrlar soni. Fayl orqali — quvurda bo'laklangan mp4 davomiyligi noto'g'ri chiqadi. */
export function probe(data) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "insof-kamera-qa-")), f = path.join(dir, "x.mp4");
  writeFileSync(f, data);
  const r = spawnSync("ffprobe", ["-v", "error", "-count_packets", "-show_entries", "stream=codec_type,codec_name,width,height,nb_read_packets", "-show_entries", "format=duration", "-of", "json", f], { maxBuffer: 1e7 });
  rmSync(dir, { recursive: true, force: true });
  const j = JSON.parse(r.stdout.toString("utf8") || "{}"), streams = j.streams ?? [];
  const pick = (t) => { const s = streams.find((x) => x.codec_type === t); return s ? { codec: s.codec_name, width: s.width, height: s.height, packets: Number(s.nb_read_packets) } : null; };
  return { video: pick("video"), audio: pick("audio"), duration: Number(j.format?.duration) || 0, error: r.stderr.toString("utf8").trim() };
}
