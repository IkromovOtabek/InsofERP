/**
 * QA (C) — Kameralar: «iliq» oqim va joy bo'shatish (`lib/kamera/hub`), uzilish xabari bir marta ketishi (`lib/kamera/watch`),
 * zavod dasturining o'zini yangilashi va yaramagan nusxadan qaytishi (`src/kamera/insof-kamera.mjs`, soxta ERP bilan),
 * vazifalar (`hub.call`), kalit qotirish, ro'yxatdan tushgan kamera, obyekt chegarasi, devor kadrlari, yuklab olish navbati.
 * Server va ffmpeg kerak emas. Kamera jadvallarini tozalaydi — faqat test bazasida.
 *
 *   DATABASE_URL=postgresql://otabek@localhost:5432/insof_test_kamera npx tsx scripts/qa/c-kamera.ts
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { spawn } from "node:child_process";
import { createHash, generateKeyPairSync } from "node:crypto";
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
  const { hub, MAX_STREAMS, MAX_USER_VIEWERS } = await import("@/lib/kamera/hub");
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
  const events = (type: string) => db.cameraEvent.findMany({ where: { agentId: a.id, type }, select: { at: true, endedAt: true, camera: { select: { ref: true } } } });
  const near = (d: Date | null | undefined, min: number) => !!d && Math.abs(d.getTime() - now - min * MIN) < MIN / 2;
  report(true, true, false); await at(0);
  report(false, true, false); await at(1);
  check("2.1 qisqa uzilishda xabar yo'q", (await fresh()).length === 0);
  await at(7);
  let l = await fresh();
  check("2.2 5 daqiqadan keyin xabar: faqat ishlab turgan kamera", l.some((n) => n.userId === director.id) && l.every((n) => n.body === "Kamera 1"), l.map((n) => n.body));
  const others = await db.user.count({ where: { id: { in: l.flatMap((n) => n.userId ?? []) }, role: { notIn: ["DIRECTOR"] } } });
  check("2.3 ruxsati yo'q xodimlarga ketmaydi", others === 0, others);
  let ev = await events("CAMERA_DOWN");
  check("2.9 hodisa: haqiqiy uzilgan vaqti bilan, davom etyapti", ev.length === 1 && ev[0].camera?.ref === "x:1" && near(ev[0].at, 1) && !ev[0].endedAt, ev);
  await at(60);
  check("2.4 takrorlanmaydi", (await fresh()).length === 0);
  await Promise.all([at(60), at(60)]);
  check("2.10 hodisa ham takrorlanmaydi", (await events("CAMERA_DOWN")).length === 1);
  report(true, true, false); await at(61);
  l = await fresh();
  check("2.5 tiklanganda bitta xabar", l.length > 0 && l.every((n) => n.title === "Kamera tiklandi"), l.map((n) => n.title));
  await at(62);
  ev = await events("CAMERA_DOWN");
  check("2.11 tiklangan vaqti bir marta yoziladi", ev.length === 1 && near(ev[0].endedAt, 61), ev);
  // Dastur uzildi: hub'da bu dastur ko'rinmasin
  (hub as unknown as { agents: Map<string, unknown> }).agents.delete(a.id);
  await at(5);
  check("2.6 kompyuter 12 daqiqagacha uzilsa — jim", (await fresh()).length === 0);
  await at(13); await at(14);
  l = await fresh();
  check("2.7 kompyuter uzildi — bir marta", l.filter((n) => n.userId === director.id).length === 1 && l[0].title === "Kameralar bilan aloqa uzildi", l.map((n) => n.title));
  ev = await events("AGENT_DOWN");
  check("2.12 kompyuter hodisasi bitta, oxirgi aloqa vaqti bilan", ev.length === 1 && near(ev[0].at, 0) && !ev[0].endedAt && !ev[0].camera, ev);
  report(true, true, false); await at(20);
  l = await fresh();
  check("2.8 kompyuter tiklandi", l.length > 0 && l.every((n) => n.title === "Kameralar bilan aloqa tiklandi"), l.map((n) => n.title));
  check("2.13 kompyuter hodisasi yopildi", near((await events("AGENT_DOWN"))[0]?.endedAt, 20));

  const { cameraStats } = await import("@/lib/kamera/stats");
  const me = { userId: director.id, login: director.login, fullName: director.fullName, role: director.role };
  hub.setOnline(a.id, [{ ref: "x:1", online: true, recording: true }, { ref: "x:2", online: null }, { ref: "x:3", online: false, recording: false }]);
  const st = await cameraStats(me);
  check("2.14 umumiy raqamlar", st.total === 3 && st.online === 1 && st.offline === 1 && st.unknown === 1 && st.recording === 1 && st.recordingUnknown === 1, st);
  await db.cameraEvent.deleteMany();
  const midnight = new Date(Math.floor((now + 5 * 60 * MIN) / 86_400_000) * 86_400_000 - 5 * 60 * MIN);
  const cam1 = await db.camera.findFirstOrThrow({ where: { agentId: a.id, ref: "x:1" } });
  await db.cameraEvent.createMany({ data: [-1, 0].map((s) => ({ agentId: a.id, cameraId: cam1.id, type: "CAMERA_DOWN", at: new Date(midnight.getTime() + s * 1000) })) });
  const day = await cameraStats(me);
  check("2.15 «bugun» — Toshkent kuni bo'yicha", day.eventsToday === 1 && day.recentDown.length === 2 && day.recentDown[0].at > day.recentDown[1].at, day);
  await db.cameraAgent.deleteMany();
  await db.notification.deleteMany({ where: { type: "CAMERA_STATUS" } });

  section("4. Vazifalar");
  type Task = { id: string; type: string; data: unknown };
  const tasks = async (id: string) => (await hub.command(id, "", new AbortController().signal)).tasks as Task[];
  hub.touch("vz"); hub.touch("begona");
  hub.setInfo("vz", { version: "1.4.0", publicKey: null }); hub.setInfo("begona", { version: "1.4.0", publicKey: null });
  let answers = 0;
  const job = hub.call("vz", "ptz", { ref: "r:1" }, 5_000).then((x) => { answers++; return x; });
  const [t1] = await tasks("vz");
  check("4.1 vazifa faqat o'z dasturiga ketadi", t1?.type === "ptz" && (await tasks("begona")).length === 0);
  check("4.2 natija kelguncha takror beriladi", (await tasks("vz"))[0]?.id === t1.id);
  hub.settle("begona", t1.id, { ok: "begona" }); await sleep(20);
  check("4.3 begona dastur natijasi qabul qilinmaydi", answers === 0 && hub.pending("vz", t1.id) && !hub.pending("begona", t1.id));
  hub.settle("vz", t1.id, { ok: 1 }); hub.settle("vz", t1.id, { ok: 2 });
  const got = await job;
  check("4.4 natija bir marta", "ok" in got && got.ok === 1 && answers === 1 && (await tasks("vz")).length === 0, got);
  const t0 = Date.now(), late = await hub.call("vz", "tekshir", { secret: "x" }, 200);
  check("4.5 muddat: xato qaytadi, vazifa (parol bilan) o'chadi", "error" in late && Date.now() - t0 < 1_000 && (await tasks("vz")).length === 0, late);
  hub.setInfo("begona", { version: "1.3.0", publicKey: null });
  const old = await Promise.race([hub.call("begona", "tekshir", {}, 5_000), sleep(300).then(() => null)]);
  check("4.6 eski dastur — darhol tushunarli xato", !!old && "error" in old, old);
  const cut = hub.call("vz", "qidir", {}, 5_000); hub.drop("vz");
  check("4.7 kompyuter uzilsa kutayotgan vazifa tugaydi", "error" in ((await Promise.race([cut, sleep(300).then(() => ({}))])) as object));
  check("4.8 aloqasi yo'q dastur — offline", ((await hub.call("yoq", "qidir", {}, 5_000)) as { code?: string }).code === "offline");

  section("5. Yuklab olish navbati va tana chegarasi");
  hub.touch("yk");
  let queued = 0, ended: string | undefined;
  const slow = { push: (d: Uint8Array) => { queued += d.length; }, backlog: () => queued, open: () => {}, end: (e?: string) => { ended = e ?? "tugadi"; } };
  hub.watch({ agentId: "yk", ref: "r:1" }, { main: true, h264: false, from: 1_000, to: 60_000, full: true }, slow);
  const full = (await hub.command("yk", "", new AbortController().signal)).streams[0].sid;
  const piece = (kind: "bosh" | "kalit" | "davom", mb: number) => hub.putFragment("yk", full, { kind, data: new Uint8Array(mb * 1024 * 1024), codec: "avc1.42C01E" });
  await piece("bosh", 0.01);
  let sent = 0;
  const MB = 1024 * 1024;
  const feed = (async () => { while (sent < 40) { if (!(await piece(sent % 5 ? "davom" : "kalit", 1))) break; sent++; } })();
  await sleep(700);
  check("5.1 brauzer ulgurmasa dastur kutadi, navbat 4 MB atrofida qoladi", sent < 6 && queued < 6 * MB, `${sent} ta, ${(queued / MB).toFixed(1)} MB`);
  const before5 = sent; queued = 0; await sleep(400);
  check("5.2 brauzer ulgursa davom etadi, bo'lak tashlanmaydi", sent > before5, sent);
  await Promise.race([feed, sleep(20_000)]);
  check("5.3 15 soniyadan ortiq qotib qolsa — xato bilan yopiladi", !!ended && sent < 40, ended);
  hub.drop("yk");
  const { readBody } = await import("@/lib/kamera/agent-auth");
  let pulled = 0;
  const endless = new ReadableStream<Uint8Array>({ pull: (c) => { pulled += 64 * 1024; if (pulled > 50 * MB) c.close(); else c.enqueue(new Uint8Array(64 * 1024)); } });
  const big = await readBody(new Request("http://x/", { method: "POST", body: endless, duplex: "half" } as RequestInit), MB);
  check("5.4 content-length'siz katta tana chegarada to'xtaydi", big === null && pulled < 2 * MB, `${(pulled / MB).toFixed(1)} MB o'qildi`);

  hub.touch("ch");
  const ends: string[] = [];
  const user = (id: string, tag = "") => ({ ...viewer(), user: id, end: (e?: string) => { ends.push(`${tag}:${e ?? ""}`); } });
  const open = (ref: string, o: object, u: string, tag = "") => hub.watch({ agentId: "ch", ref }, { main: false, h264: false, ...o }, user(u, tag));
  open("a:1", { from: 1_000, to: 2_000 }, "ali", "eski");
  check("5.5 xodim yangi yozuv ochsa oldingisi yopiladi", typeof open("a:2", { from: 1_000, to: 2_000 }, "ali", "yangi") === "function" && ends.length === 1 && ends[0].startsWith("eski:"), ends);
  open("a:3", { from: 1_000, to: 2_000, full: true }, "vali");
  check("5.6 bir xodimga bitta yuklab olish", typeof open("a:4", { from: 1_000, to: 2_000, full: true }, "vali") === "string");
  hub.drop("ch");
  for (let i = 0; i < MAX_USER_VIEWERS; i++) open("b:1", {}, "ali");
  check("5.7 bir xodim hamma joyni egallab olmaydi", typeof open("b:1", {}, "ali") === "string" && typeof open("b:1", {}, "vali") === "function");
  hub.drop("ch");

  section("6. Kalit qotirish va ro'yxatdan tushgan kamera");
  const { hashKey, newKey } = await import("@/lib/kamera/agent-auth");
  const { POST: holat } = await import("@/app/api/kamera/agent/holat/route");
  const key = newKey(), b = await db.cameraAgent.create({ data: { name: "QA 1.4", keyHash: hashKey(key) } });
  const spki = () => generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const post = async (o: object) => (await holat(new Request("http://x/api/kamera/agent/holat", { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify({ version: "1.4.0", platform: "QA", recorders: [], cameras: [], ...o }) }))).status;
  const k1 = spki(), k2 = spki();
  check("6.1 eski dastur hisoboti (yangi maydonlarsiz) qabul qilinadi", await post({ version: "1.3.0" }) === 204 && hub.publicKey(b.id) === null);
  await post({ publicKey: k1 });
  const pinned = (await db.cameraAgent.findUniqueOrThrow({ where: { id: b.id } })).publicKeyHash;
  check("6.2 birinchi kalit qotiriladi", hub.publicKey(b.id) === k1 && pinned === createHash("sha256").update(k1).digest("hex"), pinned);
  await post({ publicKey: k2 });
  check("6.3 kalit almashsa — parol so'ralmaydi, iz o'zgarmaydi", hub.publicKey(b.id) === null && hub.keyMismatch(b.id) && (await db.cameraAgent.findUniqueOrThrow({ where: { id: b.id } })).publicKeyHash === pinned);

  const { POST: natija } = await import("@/app/api/kamera/agent/natija/route");
  hub.setInfo(b.id, { version: "1.4.0", publicKey: k1 });
  const asked = hub.call(b.id, "tekshir", {}, 3_000), [job6] = await tasks(b.id);
  await natija(new Request(`http://x/api/kamera/agent/natija?id=${job6.id}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ error: "Xato rtsp://admin:p@ss@10.0.0.1/x", code: "auth" }) }));
  const hid = await asked as { error?: string; code?: string };
  check("6.9 dastur xatosidagi login/parol ERP'ga o'tmaydi", hid.code === "auth" && !!hid.error && !/admin|p@ss/.test(hid.error), hid);

  // Uzilgan kanalning surati yo'q: dastur maydonni umuman yubormaydi — registrator baribir ulanishi kerak
  const { runTask } = await import("@/lib/kamera/tasks");
  const checked = runTask(b.id, "tekshir", {}), [job7] = await tasks(b.id);
  await natija(new Request(`http://x/api/kamera/agent/natija?id=${job7.id}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify({ ok: { token: "t", brand: "Hikvision", model: null, type: "nvr", channels: [{ ch: 1, name: "A", online: true, shot: "/9j/AAAA" }, { ch: 2, name: "B", online: false }] } }) }));
  const dev7 = await checked;
  check("6.10 suratsiz (uzilgan) kanal registratorni rad ettirmaydi", "ok" in dev7 && dev7.ok.channels[0].shot === "/9j/AAAA" && dev7.ok.channels[1].shot === undefined && dev7.ok.model === "", dev7);

  const { hideLogin } = await import("@/lib/kamera/agent-auth"), t8 = Date.now();
  hideLogin("/".repeat(5_000_000));
  check("6.11 ulkan xato matni serverni qotirmaydi", Date.now() - t8 < 500, Date.now() - t8);
  const { canReplay } = await import("@/lib/kamera/access"), only = (...b: string[]) => ({ role: "SALES" as const, perms: { kamera: b } });
  check("6.12 arxiv huquqisiz yozuv faqat reys kameralarida", !canReplay(only("@jonli"), { place: null }) && canReplay(only("@jonli"), { place: "GATE" }) && canReplay(only("@arxiv"), { place: null }) && !canReplay(only("@hodisalar"), { place: "GATE" }));

  const bru = await db.brigade.create({ data: { name: `QA BRU ${now}`, isBru: true } });
  const rec = { recorders: [{ id: "abc", brand: "Hikvision", model: "DS", host: "10.0.0.5", error: null, channels: 1, type: "nvr", serial: "S1" }],
    cameras: [{ ref: "abc:1", name: "Camera 01", online: true, recording: true, info: { main: { codec: "h264", width: 1920, height: 1080 }, sub: null, ptz: true, audio: null, archive: true } }] };
  check("6.4 to'liq hisobot qabul qilinadi", await post(rec) === 204);
  const c0 = await db.camera.findUniqueOrThrow({ where: { agentId_ref: { agentId: b.id, ref: "abc:1" } } });
  check("6.5 imkoniyatlar saqlandi", (c0.info as { ptz?: boolean } | null)?.ptz === true && hub.recording(b.id, "abc:1") === true, c0.info);
  await db.camera.update({ where: { id: c0.id }, data: { name: "Darvoza", place: "LOADING", bruId: bru.id } });
  await post({});
  const gone = await db.camera.findUnique({ where: { id: c0.id } });
  const { visibleCameras, findCamera } = await import("@/lib/kamera/access");
  check("6.6 bo'sh ro'yxat kelsa nom va BRU saqlanadi", gone?.name === "Darvoza" && gone.bruId === bru.id && !!gone.removedAt, gone);
  check("6.7 ro'yxatdan tushgan kamera ko'rinmaydi", !(await visibleCameras(me)).some((c) => c.id === c0.id) && !(await findCamera(c0.id, me)));
  await post(rec);
  const back = await db.camera.findUnique({ where: { id: c0.id } });
  check("6.8 qaytsa — o'sha nom va bog'lanish bilan", back?.name === "Darvoza" && back.bruId === bru.id && !back.removedAt && (await db.camera.count({ where: { agentId: b.id } })) === 1, back);

  section("7. Obyekt chegarasi");
  const people = await db.user.findMany({ where: { role: { in: ["WAREHOUSE", "SALES"] }, isActive: true }, take: 2 });
  const [u1, u2] = people.map((u) => ({ userId: u.id, login: u.login, fullName: u.fullName, role: u.role, perms: { kamera: ["@jonli"] } }));
  const sees = async (u: typeof me) => (await visibleCameras(u)).some((c) => c.id === c0.id) && !!(await findCamera(c0.id, u));
  await db.cameraSite.deleteMany({ where: { name: { startsWith: "QA obyekt" } } });
  check("7.1 cheklangan obyekt yo'q — obyektsiz kamera ko'rinadi", await sees(u1));
  const site = await db.cameraSite.create({ data: { name: `QA obyekt ${now}`, userIds: [u1.userId] } });
  check("7.2 cheklangan obyekt bor — obyektsiz kamera faqat sozlovchiga", !(await sees(u1)) && !(await sees(u2)) && await sees(me));
  await db.camera.update({ where: { id: c0.id }, data: { siteId: site.id } });
  check("7.3 biriktirilgan xodim ko'radi, begonasi yo'q, direktor ko'radi", await sees(u1) && !(await sees(u2)) && await sees(me));
  check("7.4 kamerasi bor obyekt o'chmaydi", await db.cameraSite.delete({ where: { id: site.id } }).then(() => false, () => true) && !!(await db.camera.findUnique({ where: { id: c0.id } }))?.siteId);
  await db.camera.update({ where: { id: c0.id }, data: { siteId: null } });
  await db.cameraSite.delete({ where: { id: site.id } });
  await db.cameraAgent.deleteMany();
  await db.brigade.delete({ where: { id: bru.id } });
  hub.drop(a.id); hub.drop(b.id);

  section("8. Devor kadrlari");
  const { WallParser } = await import("@/app/(app)/kameralar/wall-frames");
  const src = [{ index: 0, type: 1, n: 700 }, { index: 3, type: 2, n: 70_000 }, { index: 0, type: 5, n: 0 }, { index: 15, type: 4, n: 21 }, { index: 1, type: 3, n: 1 }];
  const wire = Buffer.concat(src.map(({ index, type, n }, i) => { const h = Buffer.alloc(6); h[0] = index; h[1] = type; h.writeUInt32BE(n, 2); return Buffer.concat([h, Buffer.alloc(n, i + 1)]); }));
  const parse = (sizes: () => number) => { const p = new WallParser(), out = []; for (let o = 0; o < wire.length;) { const n = sizes(); out.push(...p.push(new Uint8Array(wire.subarray(o, o + n)))); o += n; } return out; };
  const same = (out: { index: number; type: number; data: Uint8Array }[]) => out.length === src.length && out.every((f, i) => f.index === src[i].index && f.type === src[i].type && f.data.length === src[i].n && f.data.every((x) => x === i + 1));
  let seed = 7;
  const rnd = () => 1 + (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 5_000;
  check("8.1 hammasi bitta bo'lakda", same(parse(() => wire.length)));
  check("8.2 bittadan bayt", same(parse(() => 1)));
  check("8.3 tasodifiy bo'laklar", Array.from({ length: 20 }, () => same(parse(rnd))).every(Boolean));
  check("8.4 buzuq uzunlik xotirani to'ldirmaydi", (() => { try { new WallParser().push(new Uint8Array([0, 2, 255, 255, 255, 255, 0])); return false; } catch { return true; } })());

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
  const { freePort } = await import("./kamera-lib.mjs"), port = String(await freePort());
  wrongHash = true;
  const child = spawn(process.execPath, [app], { env: { ...process.env, INSOF_KAMERA_DIR: dir, INSOF_KAMERA_PORT: port, INSOF_KAMERA_SINOV_MS: "6000" }, stdio: "ignore" });
  const current = () => readFileSync(app, "utf8");
  const journal = () => (existsSync(path.join(dir, "jurnal.log")) ? readFileSync(path.join(dir, "jurnal.log"), "utf8") : "");
  try {
    check("3.1 belgisi mos kelmagan fayl o'rnatilmaydi", await until(() => journal().includes("mos kelmadi")) && current() === start);
    child.kill("SIGTERM"); await sleep(700);

    wrongHash = false; downloads = 0;
    const second = spawn(process.execPath, [app], { env: { ...process.env, INSOF_KAMERA_DIR: dir, INSOF_KAMERA_PORT: port, INSOF_KAMERA_SINOV_MS: "6000" }, stdio: "ignore" });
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
