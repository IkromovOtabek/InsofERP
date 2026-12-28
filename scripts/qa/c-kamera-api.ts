/**
 * QA (C) — Kameralar boshidan oxirigacha: ishlab turgan ERP + haqiqiy «Insof Kamera» jarayoni + sun'iy registrator (`kamera-nvr.mjs`).
 * Qurilma ERP'dagi ustadagidek ulanadi (server action'lar brauzer kabi chaqiriladi), video va suratlar HTTP orqali tekshiriladi.
 *
 *   QA_BASE=http://localhost:3101 npx tsx scripts/qa/c-kamera-api.ts [asosiy|ruxsat|uzilish|resurs …]     (sukut: hammasi)
 *
 * QA_USTASIZ=1 — server INSOF_KAMERA_SINOV_HOST'siz ko'tarilgan bo'lsa: qurilma dasturning o'z sahifasidan (8377 o'rniga vaqtinchalik port)
 * qo'shiladi, ustaga tegishli tekshiruvlar (0.2–0.3, 4.1–4.6) O'TKAZIB YUBORILADI — to'liq natija hisoblanmaydi.
 *
 * Server shu test bazasi (`insof_test…`) va shu papkadagi `.next` bilan, INSOF_ENV=test INSOF_KAMERA_SINOV_HOST=127.0.0.1 muhitida
 * ko'tarilgan bo'lsin: qurilma 127.0.0.1 da, boshqa paytda ERP bunday manzilni rad etadi. O'z xodimlari (`qa.kamera.*`),
 * kompyuteri va obyektini yaratadi va oxirida tozalaydi. Tarmoqdan qidirish sinalmaydi — haqiqiy qurilmalarga so'rov ketmasin.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

process.env.QA_BASE ??= "http://localhost:3101";
type Cam = { id: string; ref: string };
type Row = { id: string; online: boolean | null; shot: number | null; agent: boolean; recording: boolean | null };
const HOUR = 3_600_000;

async function main() {
  const { BASE, check, section, done, webCookie } = await import("./c-lib");
  const { PASS, probe, seal, sleep, startAgent, startNvr, until } = await import("./kamera-lib.mjs");
  const { db } = await import("@/lib/db");
  const { WallParser } = await import("@/app/(app)/kameralar/wall-frames");
  const only = process.argv.slice(2), runs = (b: string) => !only.length || only.includes(b);

  /** Brauzer va bazaga chiqqan hamma matn — oxirida ichidan parol qidiriladi */
  const seen: string[] = [];
  const cookies: Record<string, string> = {};
  const get = async (p: string, who?: string, init: RequestInit = {}) => {
    const r = await fetch(BASE + p, { redirect: "manual", ...init, headers: { ...(who ? { cookie: cookies[who] } : {}), ...init.headers } });
    const body = Buffer.from(await r.arrayBuffer()), text = body.toString("utf8");
    if (!/image|video/.test(r.headers.get("content-type") ?? "")) seen.push(text);
    let json = null;
    try { json = JSON.parse(text); } catch { /* matn */ }
    return { status: r.status, headers: r.headers, body, text, json };
  };
  /** Oqimni ochib, `enough` bo'lguncha o'qiydi va brauzer oynasi yopilgandek uzadi */
  const stream = async (p: string, who: string, enough: (b: Buffer) => boolean, ms = 25_000) => {
    const stop = new AbortController(), t = setTimeout(() => stop.abort(), ms), parts: Buffer[] = [];
    let status = 0, codec = "", ended = false, error = "";
    try {
      const r = await fetch(BASE + p, { headers: { cookie: cookies[who] }, signal: stop.signal });
      status = r.status; codec = r.headers.get("x-codec") ?? "";
      if (status !== 200) { error = await r.text(); seen.push(error); }
      else for (const rd = r.body!.getReader(); ;) {
        const x = await rd.read();
        if (x.done) { ended = true; break; }
        parts.push(Buffer.from(x.value));
        if (enough(Buffer.concat(parts))) break;
      }
    } catch { ended = !stop.signal.aborted; }
    clearTimeout(t); stop.abort();
    return { status, codec, error, ended, body: Buffer.concat(parts) };
  };
  const kb = (n: number) => (b: Buffer) => b.length > n * 1024;

  /* ── Tayyorlash ── */
  section("0. Tayyorlash");
  if ((await fetch(`${BASE}/login`).catch(() => null))?.status !== 200) throw new Error(`Server javob bermadi: ${BASE}`);
  const cleanUsers = async () => {
    const ids = (await db.user.findMany({ where: { login: { startsWith: "qa.kamera." } }, select: { id: true } })).map((u) => u.id);
    await db.auditLog.deleteMany({ where: { userId: { in: ids } } });
    await db.notification.deleteMany({ where: { userId: { in: ids } } });
    await db.user.deleteMany({ where: { id: { in: ids } } });
  };
  await cleanUsers();
  const users = {
    direktor: { role: "DIRECTOR" as const, perms: undefined },
    operator: { role: "WAREHOUSE" as const, perms: { kamera: ["@jonli", "@arxiv", "ptz", "download"] } },
    koruvchi: { role: "WAREHOUSE" as const, perms: { kamera: ["@jonli", "@arxiv"] } },
    faqatJonli: { role: "SALES" as const, perms: { kamera: ["@jonli"] } },
    begona: { role: "SALES" as const, perms: undefined },
  };
  const uid: Record<string, string> = {};
  for (const [k, u] of Object.entries(users)) {
    const x = await db.user.create({ data: { login: `qa.kamera.${k}`, passwordHash: "-", fullName: `QA ${k}`, role: u.role, perms: u.perms } });
    uid[k] = x.id; cookies[k] = await webCookie(x);
  }
  const key = `ik_${randomBytes(32).toString("base64url")}`;
  const comp = await db.cameraAgent.create({ data: { name: "QA e2e kompyuter", keyHash: createHash("sha256").update(key).digest("hex") } });
  const nvr = await startNvr("nvr10", [19080, 19554]);
  let agent: Awaited<ReturnType<typeof startAgent>> | null = null;

  // Action id'lari manifestga sahifa birinchi ochilganda (dev) yoziladi
  await get("/kameralar/ulash", "direktor");
  const { Client } = await import("./client.mjs");
  const act = async (name: string, args: unknown[], who = "direktor") => {
    const c = new Client();
    c.cookies = Object.fromEntries([cookies[who].split(/=(.*)/s).slice(0, 2)]);
    const r = await c.action(`(app)/kameralar/ulash/actions#${name}`, args as never[], "/kameralar/ulash");
    seen.push(r.text);
    return { status: r.status, value: flight(r.text) as { error?: string; code?: string; ok?: boolean } | undefined };
  };
  const seals: string[] = [];
  let publicKey = "";
  const ulash = async (user: keyof typeof PASS, pass: string = PASS[user]) => {
    const d = { host: nvr.host, port: nvr.port, https: false, rtspPort: nvr.rtspPort, kind: "auto", at: Date.now() };
    const secret = await seal(publicKey, { user, pass }, d);
    seals.push(secret);
    return (await act("checkDevice", [comp.id, { ...d, secret }])).value as { error?: string; code?: string; device?: { token: string; model: string; serial?: string; type: string; duplicate?: string; channels: { ch: number; name: string; online: boolean; ptz: boolean; shot?: string }[] } } | undefined;
  };

  try {
    const code = await fetch(`${BASE}/api/kamera/agent/dastur`, { headers: { authorization: `Bearer ${key}` } });
    if (code.status !== 200) throw new Error(`Dastur fayli berilmadi (${code.status}) — server boshqa bazada bo'lishi mumkin`);
    const dir = mkdtempSync(path.join(os.tmpdir(), "insof-kamera-qa-")), source = path.join(dir, "insof-kamera.mjs");
    writeFileSync(source, Buffer.from(await code.arrayBuffer()));
    agent = await startAgent({ erp: BASE, key, dir, source, port: 18390 });
    // Sahifaga chiqadigan ochiq kalit (SPKI, RSA-2048). Bazada boshqa kompyuterlar ham bo'lishi mumkin — o'zimizniki izi bo'yicha
    publicKey = await until(async () => {
      const hash = (await db.cameraAgent.findUniqueOrThrow({ where: { id: comp.id } })).publicKeyHash, keys = (await get("/kameralar/ulash", "direktor")).text.match(/MII[A-Za-z0-9+/]{385,392}={0,2}/g) ?? [];
      return keys.find((k) => [createHash("sha256").update(k).digest("hex"), createHash("sha256").update(Buffer.from(k, "base64")).digest("hex")].includes(hash ?? ""));
    }, 25_000, 1_000) ?? "";
    check("0.1 dastur ulandi, ochiq kaliti ustada bor", !!publicKey);
    if (!publicKey) throw new Error("Ochiq kalit yo'q — qurilmani ulab bo'lmaydi");
    const wizard = process.env.QA_USTASIZ !== "1";
    if (!wizard) {
      console.log("  ! QA_USTASIZ=1: usta orqali ulash tekshirilmaydi");
      const add = await (await fetch(`http://127.0.0.1:${agent.port}/qosh`, { method: "POST", headers: { "X-Insof": "1", "Content-Type": "application/json" }, body: JSON.stringify({ host: nvr.host, port: nvr.port, user: "sinov", pass: PASS.sinov }) })).json() as { error?: string };
      if (add.error) throw new Error(add.error);
      await until(() => db.camera.count({ where: { agentId: comp.id } }), 15_000);
      const off = await db.camera.findFirst({ where: { agentId: comp.id, ref: { endsWith: ":3" } } });
      const isOff = await until(async () => (((await get("/api/kamera/holat?k=", "direktor")).json ?? []) as Row[]).find((r) => r.id === off?.id)?.online === false, 15_000, 500);
      const dead = await stream(`/api/kamera/${off?.id}/oqim`, "direktor", kb(1));
      check("0.2b uzilgan kanal: holati «aloqa yo'q», video o'rniga xato", !!isOff && dead.status === 503 && !!JSON.parse(dead.error || "{}").error, [isOff, dead.status, dead.error]);
      await db.camera.updateMany({ where: { agentId: comp.id, ref: { endsWith: ":1" } }, data: { name: "QA Darvoza" } });
    } else {
      const x = await ulash("sinov");
      check("0.2 tekshirish: model, kanallar, namuna surat", x?.device?.model === "DS-7732NI-SINOV" && x.device.channels.length === 4 && Buffer.from(x.device.channels[0].shot ?? "", "base64")[0] === 0xff, x?.error ?? x?.device?.channels?.length);
      const off = x?.device?.channels.find((c) => c.ch === 3);
      check("0.2a bitta kanali uzilgan registrator ham ulanadi: kanal «aloqa yo'q», suratsiz", off?.online === false && !off.shot, x?.error ?? off);
      if (!x?.device) throw new Error("Qurilma ulanmadi — qolgan tekshiruvlar ma'nosiz (server INSOF_ENV=test INSOF_KAMERA_SINOV_HOST=127.0.0.1 bilan ko'tarilganmi?)");
      const add = await act("addDevice", [comp.id, { token: x.device.token, name: "QA registrator", channels: [{ ch: 1, name: "QA Darvoza" }, { ch: 2, name: "" }, { ch: 10, name: "QA Ombor" }] }]);
      check("0.3 bir yo'la 3 kamera qo'shildi", add.value?.ok === true, add.value);
    }
    const cams = await db.camera.findMany({ where: { agentId: comp.id, removedAt: null } });
    const cam = (ch: number): Cam => cams.find((c) => c.ref.endsWith(`:${ch}`)) ?? { id: "yoq", ref: "" };
    const [c1, c2, c10] = [cam(1), cam(2), cam(10)], recorder = c1.ref.split(":")[0];
    check("0.4 bazada faqat tanlanganlari, nomi bilan", cams.length === (wizard ? 3 : 4) && cams.find((c) => c.id === c1.id)?.name === "QA Darvoza", cams.map((c) => c.ref));
    const rows = async (who = "direktor", k = "") => ((await get(`/api/kamera/holat?k=${k}`, who)).json ?? []) as Row[];
    check("0.5 holat: aloqada", !!(await until(async () => (await rows()).find((r) => r.id === c1.id)?.online === true, 15_000, 500)));

    if (runs("asosiy")) {
      section("1. Jonli video");
      const t0 = Date.now(), sub = await stream(`/api/kamera/${c1.id}/oqim`, "direktor", kb(60));
      const v = probe(sub.body);
      check("1.1 kichik oqim: birinchi bo'laklar va kodek", sub.status === 200 && /^avc1\.[0-9A-F]{6}$/.test(sub.codec) && v.video?.width === 320 && !v.audio, sub.error || { ...v, codec: sub.codec });
      console.log(`    (ochilishi va 60 KB: ${Date.now() - t0} ms)`);
      const main = await stream(`/api/kamera/${c1.id}/oqim?sifat=asosiy&ovoz=1`, "direktor", kb(150)), m = probe(main.body);
      check("1.2 tiniq oqim ovoz bilan", /^avc1\.\w{6},mp4a\.40\.2$/.test(main.codec) && m.video?.width === 640 && m.audio?.codec === "aac", main.error || { ...m, codec: main.codec });
      const hevc = await stream(`/api/kamera/${c2.id}/oqim`, "direktor", kb(20)), conv = await stream(`/api/kamera/${c2.id}/oqim?h264=1`, "direktor", kb(20));
      check("1.3 H.265: o'zi va H.264 ga o'girilgani", /^hvc1\./.test(hevc.codec) && /^avc1\./.test(conv.codec) && probe(conv.body).video?.codec === "h264", [hevc.codec || hevc.error, conv.codec || conv.error]);
      const k = [c1, c2, c10].map((c) => c.id), parser = new WallParser(), got = new Map<string, number>();
      let read = 0;
      const wall = await stream(`/api/kamera/devor?k=${k.join()}&h264=${c2.id}`, "direktor", (b) => {
        for (const f of parser.push(new Uint8Array(b.subarray(read)))) got.set(`${f.index}/${f.type}`, (got.get(`${f.index}/${f.type}`) ?? 0) + 1);
        read = b.length;
        return [0, 1, 2].every((i) => got.has(`${i}/1`) && got.has(`${i}/2`) && (got.get(`${i}/3`) ?? 0) > 1);
      });
      check("1.4 devor: bitta javobda 3 kamera", wall.status === 200 && [0, 1, 2].every((i) => got.get(`${i}/1`) === 1 && got.has(`${i}/2`)), wall.error || Object.fromEntries(got));
      const shot = await until(async () => { await rows("direktor", c1.id); const r = await get(`/api/kamera/${c1.id}/surat`, "direktor"); return r.status === 200 ? r : null; }, 20_000, 1_000);
      check("1.5 surat (JPEG)", shot?.body[0] === 0xff && shot.body[1] === 0xd8);

      section("2. Arxiv");
      const to = Date.now(), from = to - 6 * HOUR;
      const rec = await get(`/api/kamera/${c1.id}/yozuvlar?dan=${from}&gacha=${to}`, "direktor"), seg = (rec.json?.segments ?? []) as { from: number; to: number }[];
      const want = (JSON.parse(await nvr.get("segment?ch=1")) as typeof seg).filter((s) => s.to > from).map((s) => ({ from: Math.max(s.from, from), to: Math.min(s.to, to) }));
      check("2.1 yozuv oraliqlari haqiqiy vaqtda", seg.length === want.length && seg.every((s, i) => Math.abs(s.from - want[i].from) < 5_000 && Math.abs(s.to - want[i].to) < 10_000), rec.json);
      check("2.2 noto'g'ri va uzun oraliq rad", (await get(`/api/kamera/${c1.id}/yozuvlar?dan=${to}&gacha=${from}`, "direktor")).status === 400 && (await get(`/api/kamera/${c1.id}/yozuvlar?dan=${to - 25 * HOUR}&gacha=${to}`, "direktor")).status === 400);
      const at = to - 30 * 60_000, old = await stream(`/api/kamera/${c1.id}/oqim?sifat=asosiy&vaqt=${at}`, "direktor", kb(60));
      const asked = Date.parse((await nvr.get("yozuv")).replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z?/, "$1-$2-$3T$4:$5:$6Z")) - 307 * 60_000;
      check("2.3 arxiv shu paytdan (registrator soati 7 daqiqa oldinda)", old.status === 200 && probe(old.body).video?.width === 640 && Math.abs(asked - at) < 3_000, old.error || asked - at);
      const gone = await stream(`/api/kamera/${c1.id}/oqim?sifat=asosiy&vaqt=${to - 72 * HOUR}`, "direktor", kb(1));
      check("2.4 2 kundan eski — tushunarli xato", gone.status === 503 && !!JSON.parse(gone.error).error, gone.error);
      let started = false;
      const first = stream(`/api/kamera/${c1.id}/oqim?vaqt=${at}`, "direktor", (b) => { started ||= b.length > 0; return false; }, 30_000);
      await until(() => started, 15_000);
      const t2 = Date.now(), second = await stream(`/api/kamera/${c10.id}/oqim?vaqt=${at}`, "direktor", kb(20)), closed = await first;
      check("2.5 xodim ikkinchi yozuvni ochsa — oldingisi yopiladi", second.status === 200 && started && closed.ended && Date.now() - t2 < 15_000, [second.error, started, closed.ended]);
      const dl = await get(`/api/kamera/${c1.id}/yuklab?dan=${at}&gacha=${at + 8_000}`, "direktor"), file = dl.status === 200 ? probe(dl.body) : null;
      check("2.6 yuklab olish: to'liq mp4 fayl", /attachment.*\.mp4/.test(dl.headers.get("content-disposition") ?? "") && !!file?.video && file.duration > 6 && file.duration < 10, file ?? dl.text);
      check("2.7 10 daqiqadan uzuni rad", (await get(`/api/kamera/${c1.id}/yuklab?dan=${at - 11 * 60_000}&gacha=${at}`, "direktor")).status === 400);
      const half = stream(`/api/kamera/${c1.id}/yuklab?dan=${at}&gacha=${at + 60_000}`, "direktor", () => false, 30_000).then((r) => r.ended && r.body.length > 0);
      const broken = get(`/api/kamera/${c10.id}/yuklab?dan=${at}&gacha=${at + 60_000}`, "operator").then((r) => r.status !== 200, () => true);
      await sleep(4_000); await nvr.get("uz"); await sleep(300); await nvr.get("tikla");
      check("2.8 yuklash yarmida uzilsa fayl to'liq bo'lib ko'rinmaydi", await broken && await half);

      section("3. PTZ");
      const ptz = (id: string, b: object, h: Record<string, string> = { origin: BASE }) => get(`/api/kamera/${id}/ptz`, "direktor", { method: "POST", body: JSON.stringify(b), headers: { "content-type": "application/json", ...h } });
      const nudge = { pan: 9, tilt: 0, zoom: 0 };
      const ok = await ptz(c1.id, { pan: 40, tilt: 0, zoom: 0 });
      await sleep(2_600);
      const l = JSON.parse(await nvr.get("ptz")) as { at: number; pan: number }[];
      check("3.1 buriladi va o'zi to'xtaydi", ok.status === 204 && l.length === 2 && l[0].pan === 40 && l[1].pan === 0 && l[1].at - l[0].at < 2_500, [ok.status, ok.text, l]);
      check("3.2 burilmaydigan kamera va chegaradan tashqari tezlik", (await ptz(c2.id, nudge)).status === 409 && (await ptz(c1.id, { pan: 900, tilt: 0, zoom: 0 })).status === 400);
      const evil = await Promise.all([ptz(c1.id, nudge, { origin: "https://yomon.example" }), ptz(c1.id, nudge, { "sec-fetch-site": "cross-site" }), ptz(c1.id, nudge, {}), ptz(c1.id, nudge, { origin: BASE, "content-type": "text/plain" })]);
      check("3.3 begona Origin, boshqa sayt va oddiy forma turi rad", evil.slice(0, 3).every((r) => r.status === 403) && evil[3].status === 415 && JSON.parse(await nvr.get("ptz")).length === 2, evil.map((r) => r.status));

      if (wizard) {
        section("4. Qayta ulash va parol xatosi");
        const dup = await ulash("sinov");
        check("4.1 takroriy qurilma aytiladi", dup?.device?.duplicate === "QA registrator", dup?.error ?? dup?.device?.duplicate);
        if (dup?.device) await act("addDevice", [comp.id, { token: dup.device.token, name: "QA nusxa", channels: [{ ch: 1, name: "" }] }]);
        check("4.2 takror qo'shilsa nusxa va nom o'zgarishi yo'q", await db.camera.count({ where: { agentId: comp.id, removedAt: null } }) === cams.length && (await db.camera.findUnique({ where: { id: c1.id } }))?.name === "QA Darvoza");
        const x0 = Number(await nvr.get("xato")), bad = await ulash("sinov", "notogri-parol"), x1 = Number(await nvr.get("xato"));
        check("4.3 noto'g'ri parol: qurilmaga ko'pi 2 urinish", bad?.code === "auth" && x1 - x0 <= 2, [bad, x1 - x0]);
        const more = await ulash("sinov", "yana-notogri");
        check("4.4 ketma-ket tekshirish cheklangan — qurilmaga parol ketmaydi", !!more?.error && Number(await nvr.get("xato")) === x1, more?.error);
        check("4.5 parol xatosidan keyin ulangan kamera ishlayveradi", (await stream(`/api/kamera/${c1.id}/oqim`, "direktor", kb(20))).status === 200);
        const d = { host: nvr.host, port: nvr.port, https: false, kind: "auto", at: Date.now() }, secret = await seal(publicKey, { user: "a", pass: "b" }, d);
        for (const host of ["8.8.8.8", "169.254.169.254", "localhost", "10.evil.com", "192.168.1.5.evil.com", "0.0.0.0", "::1"]) {
          const r = (await act("checkDevice", [comp.id, { ...d, host, secret }])).value;
          check(`4.6 ${host} — rad`, !!r?.error && !r.code, r);
        }
      }
    }

    if (runs("ruxsat")) {
      section("5. Ruxsatlar");
      const now = Date.now(), json = { "content-type": "application/json", origin: BASE };
      const calls = (id: string): [string, RequestInit?][] => [
        [`/api/kamera/${id}/oqim`], [`/api/kamera/${id}/surat`], [`/api/kamera/devor?k=${id}`], [`/api/kamera/${id}/yozuvlar?dan=${now - HOUR}&gacha=${now}`],
        [`/api/kamera/${id}/yuklab?dan=${now - HOUR}&gacha=${now - HOUR + 5_000}`], [`/api/kamera/${id}/ptz`, { method: "POST", body: '{"pan":5,"tilt":0,"zoom":0}', headers: json }],
      ];
      const statuses = async (who: string) => Promise.all(calls(c1.id).map(async ([p, i]) => (await get(p, who, i)).status));
      const anon = await Promise.all(calls(c1.id).map(([p, i]) => get(p, undefined, i)));
      // Middleware kirmagan odamni login sahifasiga yo'naltiradi — ma'lumot berilmaydi
      check("5.1 kirmagan odamga hech narsa ochilmaydi", anon.every((r) => [401, 403].includes(r.status) || (r.status === 307 && /\/login/.test(r.headers.get("location") ?? ""))), anon.map((r) => r.status));
      const none = await statuses("begona");
      check("5.2 kamera huquqi yo'q xodim — 403", none.every((s) => s === 403), none);
      check("5.3 holat ro'yxati ham yopiq", (await get("/api/kamera/holat", "begona")).status === 403);
      const page = await get("/kameralar", "begona");
      check("5.4 sahifa ochilmaydi", page.status !== 200, page.status);
      const p = calls(c1.id), one = async (i: number, who: string) => (await get(p[i][0], who, p[i][1])).status;
      check("5.5 ko'ruvchi: jonli ha, yuklab olish va PTZ yo'q", (await stream(p[0][0], "koruvchi", kb(10))).status === 200 && await one(3, "koruvchi") === 200 && await one(4, "koruvchi") === 403 && await one(5, "koruvchi") === 403);
      const replay = `${p[0][0]}?vaqt=${now - HOUR / 2}`, bare = await get(replay, "faqatJonli");
      await db.camera.update({ where: { id: c1.id }, data: { place: "GATE" } });
      const gate = await stream(replay, "faqatJonli", kb(10));
      await db.camera.update({ where: { id: c1.id }, data: { place: null } });
      check("5.6 faqat jonli huquqi: arxiv oynasi yopiq, yozuv faqat darvoza/yuklash kamerasida (reys)", await one(3, "faqatJonli") === 403 && (await stream(p[0][0], "faqatJonli", kb(10))).status === 200 && bare.status === 403 && gate.status === 200, [bare.status, gate.status]);
      check("5.7 operator: PTZ va yuklab olish ochiq", await one(5, "operator") === 204 && await one(4, "operator") === 200 && await one(4, "operator") === 200);
      const tries = await Promise.all([act("removeDevice", [comp.id, recorder], "operator"), act("disconnectAgent", [comp.id], "operator"), act("checkDevice", [comp.id, {}], "koruvchi"), act("deleteSite", ["x"], "koruvchi")]);
      check("5.8 sozlash amallari faqat ruxsat bilan", tries.every((r) => r.value?.ok !== true) && (await db.cameraAgent.findUnique({ where: { id: comp.id } }))?.active === true && await db.camera.count({ where: { agentId: comp.id, removedAt: null } }) === cams.length);

      const form = new FormData();
      form.set("name", `QA e2e obyekt ${now}`); form.set("sort", "1"); form.append("userIds[]", uid.operator);
      const made = await act("saveSite", [undefined, form]);
      check("5.9 obyekt yaratildi", made.value?.ok === true, made.value);
      const site = await db.cameraSite.findFirstOrThrow({ where: { name: `QA e2e obyekt ${now}` } });
      try {
        await db.camera.update({ where: { id: c1.id }, data: { siteId: site.id } });
        const f = await statuses("koruvchi");
        check("5.10 begona obyekt kamerasi — 403/404", f.every((s) => s === 403 || s === 404), f);
        const list = await rows("koruvchi");
        check("5.11 ro'yxatda ham yo'q; obyektsiz kameralar ham yopiladi", list.length === 0, list.length);
        const w = await get(`/api/kamera/devor?k=${c1.id},${c10.id}`, "koruvchi");
        check("5.12 devor orqali ham ochilmaydi", w.status === 404, w.status);
        check("5.13 biriktirilgan xodim ko'radi, obyektsizini ko'rmaydi", (await rows("operator")).map((r) => r.id).join() === c1.id && (await stream(p[0][0], "operator", kb(10))).status === 200);
        const parser = new WallParser(), types: string[] = [];
        let at = 0;
        await stream(`/api/kamera/devor?k=${c10.id},${c1.id}`, "operator", (b) => { types.push(...parser.push(new Uint8Array(b.subarray(at))).map((x) => `${x.index}/${x.type}`)); at = b.length; return types.includes("1/2"); });
        check("5.14 aralash devor: begonasi xato, o'ziniki ishlaydi", types.includes("0/4") && !types.includes("0/1") && types.includes("1/1"), types.slice(0, 6));
        check("5.15 kamerasi bor obyekt o'chmaydi", !!(await act("deleteSite", [site.id])).value?.error && !!(await db.cameraSite.findUnique({ where: { id: site.id } })));
        // Ko'rib turgan paytda huquqi olinsa
        const open = stream(p[0][0], "operator", () => false, 30_000);
        await sleep(3_000);
        await db.cameraSite.update({ where: { id: site.id }, data: { userIds: [uid.koruvchi] } });
        const t = Date.now(), cut = await open;
        check("5.16 huquq olinsa ochiq video ~20 soniyada uziladi", cut.status === 200 && cut.ended && Date.now() - t < 26_000, Date.now() - t);
      } finally {
        await db.camera.updateMany({ where: { siteId: site.id }, data: { siteId: null } });
        await db.cameraSite.delete({ where: { id: site.id } });
      }
      const views = await db.auditLog.findMany({ where: { entity: "Camera", entityId: c1.id, action: "VIEW", userId: uid.operator } }), kinds = views.map((x) => (x.after as { tur?: string }).tur);
      const count = (k: string) => kinds.filter((x) => x === k).length;
      check("5.17 ko'rish auditi: jonli va PTZ bittadan, yuklab olish har safar", count("jonli") === 1 && count("ptz") === 1 && count("yuklab") === 2, kinds);
      // Kattaligi e'lon qilinmagan tana
      const big = await new Promise<string>((ok) => {
        const r = http.request(`${BASE}/api/kamera/agent/holat`, { method: "POST", headers: { authorization: `Bearer ${key}`, "transfer-encoding": "chunked" } }, (x) => { x.resume(); ok(String(x.statusCode)); });
        r.on("error", () => ok("uzildi"));
        for (let i = 0; i < 48; i++) r.write(Buffer.alloc(64 * 1024, 32));
        r.end();
      });
      check("5.18 content-length'siz katta tana rad", big === "400" || big === "413" || big === "uzildi", big);
      check("5.19 noto'g'ri kalit bilan dastur API'si yopiq", (await get("/api/kamera/agent/natija?id=x", undefined, { method: "POST", body: "{}", headers: { authorization: `Bearer ik_${"a".repeat(43)}` } })).status === 401);
    }

    if (runs("uzilish")) {
      section("6. Uzilish va qayta ulanish");
      const parser = new WallParser(), log: { at: number; index: number; type: number }[] = [];
      let at = 0, finished = false;
      const wall = stream(`/api/kamera/devor?k=${c1.id},${c10.id}`, "direktor", (b) => { for (const f of parser.push(new Uint8Array(b.subarray(at)))) log.push({ at: Date.now(), index: f.index, type: f.type }); at = b.length; return finished; }, 240_000);
      const has = (index: number, type: number, since: number) => log.some((x) => x.index === index && x.type === type && x.at >= since);
      check("6.1 devor ochildi", !!(await until(() => has(0, 2, 0) && has(1, 2, 0), 20_000)));
      let t = Date.now();
      await nvr.get("kanal?ch=1&online=0");
      check("6.2 bitta kamera uzildi — xato belgisi", !!(await until(() => has(0, 4, t), 30_000)));
      const t2 = Date.now(); await sleep(2_500);
      check("6.3 qolgan kamera ishlayveradi", log.some((x) => x.index === 1 && x.at > t2 && (x.type === 2 || x.type === 3)));
      check("6.4 holatda «aloqa yo'q»", !!(await until(async () => (await rows()).find((r) => r.id === c1.id)?.online === false, 75_000, 1_000)));
      t = Date.now(); await nvr.get("kanal?ch=1&online=1");
      check("6.5 qaytgach devorda o'zi tiklanadi", !!(await until(() => has(0, 1, t) && has(0, 2, t), 45_000)));
      t = Date.now(); await nvr.get("uz");
      check("6.6 registrator o'chdi — ikkalasi ham xato", !!(await until(() => has(0, 4, t) && has(1, 4, t), 30_000)));
      t = Date.now(); await nvr.get("tikla");
      check("6.7 registrator qaytdi — shu ulanishda tiklanadi", !!(await until(() => has(0, 2, t) && has(1, 2, t), 60_000)));
      finished = true; await wall;
      await agent.stop();
      agent = await startAgent({ erp: BASE, key, dir, source, port: 18390 });
      check("6.8 dastur qayta ishga tushsa kameralar o'zi qaytadi", !!(await until(async () => (await stream(`/api/kamera/${c1.id}/oqim`, "direktor", kb(10), 10_000)).status === 200, 40_000, 2_000)));
      check("6.9 nomlar saqlandi", (await db.camera.findUnique({ where: { id: c1.id } }))?.name === "QA Darvoza");
    }

    if (runs("resurs")) {
      section("7. Resurs");
      const a = agent, idle = async () => { await until(async () => (await nvr.get("sessiya")) === "0" && a.children() === 0, 30_000, 500); return [await nvr.get("sessiya"), a.children()]; };
      await stream(`/api/kamera/${c1.id}/oqim`, "direktor", kb(20)); await idle();
      const rss = a.rssMb();
      let opened = 0, n = 0;
      // Har safar boshqa oqim (yozuv — alohida ffmpeg), jonlisi esa «iliq» oqimga qayta ulanadi: ikkalasi ham sizib chiqmasin
      const jobs = [(i: number) => `${c1.id}/oqim?ovoz=${i % 2}`, () => `${c10.id}/oqim`, (i: number) => `${c1.id}/oqim?sifat=asosiy&ovoz=${i % 2}`, (i: number) => `${c10.id}/oqim?vaqt=${Date.now() - HOUR / 2 - i * 1000}`];
      await Promise.all(jobs.map(async (j) => { for (let i = 0; i < 15; i++) { n++; if ((await stream(`/api/kamera/${j(i)}`, "direktor", kb(1), 20_000)).status === 200) opened++; } }));
      check("7.1 60 marta ochib-yopildi", n === 60 && opened === 60, opened);
      const left = await idle();
      check("7.2 registratorda oqim, dasturda ffmpeg qolmadi", left[0] === "0" && left[1] === 0, left);
      const grown = a.rssMb() - rss;
      check("7.3 dastur xotirasi o'smadi (< 60 MB)", grown < 60, `${rss.toFixed(0)} → +${grown.toFixed(0)} MB`);
      const c = a.cpu(); await sleep(10_000);
      const busy = (a.cpu() - c) * 10;
      check("7.4 hech kim ko'rmaganda protsessor < 3%", busy < 3, `${busy.toFixed(1)}%`);
      console.log(`    (xotira ${a.rssMb().toFixed(0)} MB, o'sish ${grown.toFixed(0)} MB, protsessor ${busy.toFixed(1)}%)`);
    }

    section("8. Maxfiylik va o'chirish");
    const row = await db.cameraAgent.findUniqueOrThrow({ where: { id: comp.id }, include: { cameras: true, events: true } });
    const audit = await db.auditLog.findMany({ where: { entity: { startsWith: "Camera" }, userId: { in: Object.values(uid) } } });
    const secrets = [...Object.values(PASS).flatMap((p) => [p, encodeURIComponent(p)]), "notogri-parol", ...seals];
    const leak = (t: string) => secrets.filter((p) => t.includes(p)).map((p) => p.slice(0, 6) + "…");
    const all = seen.join("\n");
    check("8.1 server javoblarida parol yo'q", !leak(all).length && !/rtsp:\/\/[^*\s"/]+:[^*\s"/]+@/.test(all), leak(all));
    check("8.2 bazada (kompyuter, kamera, hodisa, audit) parol yo'q", !leak(JSON.stringify([row, audit])).length && audit.length > 0, audit.length);
    const files = agent.files(), dirty = files.filter((f) => leak(f.text).length).map((f) => f.name);
    check("8.3 dastur papkasi va jurnalida parol yo'q", !dirty.length && files.some((f) => f.name === "jurnal.log"), dirty);
    check("8.4 qurilma o'chirildi, kameralar ro'yxatdan tushdi, nomi saqlandi", (await act("removeDevice", [comp.id, recorder])).value?.ok === true && (await rows()).every((r) => r.id !== c1.id) && (await db.camera.findUnique({ where: { id: c1.id } }))?.name === "QA Darvoza");
    check("8.5 kompyuter uzilgach kaliti ishlamaydi", (await act("disconnectAgent", [comp.id])).value?.ok === true && (await get("/api/kamera/agent/dastur", undefined, { headers: { authorization: `Bearer ${key}` } })).status === 401);
  } finally {
    await agent?.stop(); agent?.clean(); nvr.stop();
    await db.cameraAgent.deleteMany({ where: { id: comp.id } });
    await cleanUsers();
    await db.$disconnect();
  }
  done();
}

/** Server action javobi (RSC): uzun matnlar alohida `T` qatorida keladi va `$id` bilan ulanadi — hammasi yig'iladi. */
function flight(text: string): unknown {
  const b = Buffer.from(text), rows = new Map<string, unknown>();
  for (let o = 0; o < b.length;) {
    const c = b.indexOf(":", o);
    if (c < 0) break;
    const id = b.toString("latin1", o, c);
    if (b[c + 1] === 0x54) { // T<hex uzunlik>,<matn>
      const m = b.indexOf(",", c), n = Number.parseInt(b.toString("latin1", c + 2, m), 16);
      rows.set(id, b.toString("utf8", m + 1, m + 1 + n)); o = m + 1 + n;
    } else {
        const e = b.indexOf("\n", c), end = e < 0 ? b.length : e;
        try { rows.set(id, JSON.parse(b.toString("utf8", c + 1, end))); } catch { /* xato (E) yoki dev belgisi (D, N) */ }
        o = end + 1;
      }
    }
    const open = (v: unknown): unknown => typeof v === "string" ? (/^\$@?[0-9a-f]+$/.test(v) ? open(rows.get(v.replace(/^\$@?/, ""))) : v === "$undefined" ? undefined : v.startsWith("$$") ? v.slice(1) : v)
      : Array.isArray(v) ? v.map(open) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, open(x)])) : v;
    return open((rows.get("0") as { a?: unknown } | undefined)?.a);
  }

  main().catch((e) => { console.error(e); process.exit(1); });
