#!/usr/bin/env node
/**
 * «Insof Kamera» — zavod tarmog'idagi doim yoniq kompyuterda ishlaydigan dastur (Node 20+, npm paketlarsiz; video uchun ffmpeg).
 *
 *  · Videoregistratorni (NVR/DVR) topadi, brendini aniqlaydi (Hikvision, Dahua, ONVIF) va kanallar ro'yxatini oladi.
 *  · ERP'ga faqat O'ZI chiqadi (HTTPS) — routerda port ochilmaydi.
 *  · Surat va video faqat kimdir ERP'da ko'rib turganda uzatiladi.
 *  · Registrator login/paroli shu kompyuterda shifrlangan holda turadi, ERP'ga yuborilmaydi.
 *
 * Ikki jarayon: nazoratchi (yiqilsa qayta ko'taradi, yaramagan yangilanishni qaytaradi) va ishchi (`--ish`).
 *
 * Sozlash sahifasi — faqat shu kompyuterdan: http://127.0.0.1:8377
 * Sozlama papkasi: INSOF_KAMERA_DIR yoki dastur turgan papka (config.json, kalit.bin, qurilmalar.enc, rsa.enc).
 */
import http from "node:http";
import https from "node:https";
import dgram from "node:dgram";
import net from "node:net";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fork, spawn, spawnSync } from "node:child_process";
import { constants, createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, generateKeyPairSync, privateDecrypt, randomBytes, randomUUID } from "node:crypto";

export const VERSION = "1.4.0";
const DIR = process.env.INSOF_KAMERA_DIR || path.dirname(fileURLToPath(import.meta.url));
const LOCAL_PORT = Number(process.env.INSOF_KAMERA_PORT) || 8377;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Ma'lum parollar (xom va URL shaklida): qurilma xatosi yoki ffmpeg matni orqali tashqariga chiqmasin */
const secrets = new Set();
function hide(...list) {
  for (const p of list) if (p && String(p).length > 3) for (const x of [String(p), encodeURIComponent(p), encodeURI(p)]) secrets.add(x);
}
/** Manzildagi login/parol jurnalga tushmasin */
export const scrub = (s) => {
  let t = String(s);
  for (const x of secrets) t = t.replaceAll(x, "***");
  return t.replace(/:\/\/\S*@/g, "://***@").replace(/((?:password|passwd|pwd|pass)=)[^&\s'"]*/gi, "$1***");
};
const log = (...a) => {
  const line = [new Date().toISOString(), ...a.map(scrub)].join(" ");
  if (process.stdout.isTTY) console.log(line); // fonda launchd jurnali cheksiz o'smasin
  try { // fon rejimida konsol yo'q — jurnal.log (1 MB dan oshsa yangidan)
    const f = path.join(DIR, "jurnal.log");
    if (fs.existsSync(f) && fs.statSync(f).size > 1e6) fs.renameSync(f, f + ".eski");
    fs.appendFileSync(f, line + "\n");
  } catch { /* yozib bo'lmasa — dastur to'xtamasin */ }
};

/* ───────────── Sozlama va parollar ───────────── */

const file = (n) => path.join(DIR, n);
function writePrivate(name, data) {
  fs.writeFileSync(file(name + ".tmp"), data, { mode: 0o600 });
  fs.renameSync(file(name + ".tmp"), file(name));
}
function secretKey() {
  try { return fs.readFileSync(file("kalit.bin")); } catch { /* birinchi ishga tushish */ }
  const k = randomBytes(32);
  writePrivate("kalit.bin", k);
  return k;
}
function seal(name, data) {
  const iv = randomBytes(12), c = createCipheriv("aes-256-gcm", secretKey(), iv);
  const ct = Buffer.concat([c.update(data), c.final()]);
  writePrivate(name, Buffer.concat([iv, c.getAuthTag(), ct]));
}
/** Fayl yo'q — null; buzilgan yoki kalit boshqa — xato */
function unseal(name) {
  let raw;
  try { raw = fs.readFileSync(file(name)); } catch { return null; }
  const d = createDecipheriv("aes-256-gcm", secretKey(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([d.update(raw.subarray(28)), d.final()]);
}
/** @returns {{id:string,kind:string,host:string,port:number,user:string,pass:string,https?:boolean,url?:string,name?:string,media?:number,rtspPort?:number,rtspSet?:number,serial?:string,only?:number[]}[]} */
export function loadDevices() {
  const list = JSON.parse(unseal("qurilmalar.enc")?.toString("utf8") ?? "[]");
  for (const d of list) hideDevice(d);
  return list;
}
export const saveDevices = (list) => seal("qurilmalar.enc", JSON.stringify(list));
/** Diskka faqat shu maydonlar yoziladi — qolgani (`mem`, `uris`, `skew`) har ulanishda qayta olinadi */
const KEEP = ["id", "kind", "host", "port", "https", "user", "pass", "url", "name", "media", "rtspPort", "rtspSet", "serial", "only"];
const persist = (d) => Object.fromEntries(KEEP.filter((k) => d[k] !== undefined).map((k) => [k, d[k]]));
function hideDevice(d) {
  hide(d.pass);
  if (d.url && URL.canParse(d.url)) { const p = new URL(d.url).password; hide(p); try { hide(decodeURIComponent(p)); } catch { /* foiz belgisi kodlanmagan */ } }
}

/* ── ERP sahifasidan kelgan parol: brauzerda shu kompyuterning ochiq kaliti bilan shifrlanadi, ERP serveri o'qiy olmaydi ── */

let rsa = null;
function keyPair() {
  if (rsa) return rsa;
  let der = null;
  try { der = unseal("rsa.enc"); } catch { log("rsa.enc ochilmadi — yangi kalit yaratildi"); }
  if (!der) seal("rsa.enc", der = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "der" }));
  const key = createPrivateKey({ key: der, type: "pkcs8", format: "der" });
  return rsa = { key, publicKey: createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64") };
}
export const publicKey = () => keyPair().publicKey;
/** Kalit izi: ERP'dagi bilan solishtirish uchun (base64 matn sha256 ning birinchi 16 belgisi) */
export const keyPrint = () => sha(publicKey()).slice(0, 16).match(/.{4}/g).join(" ");
const SECRET_MS = 5 * 60_000;
/** Ishlatilgan shifrlar: ushlab olingan so'rov qayta yuborilmasin */
const used = new Map();
export function openSecret({ secret, host, port, https: tls, kind = "auto", at }) {
  const bad = () => fault("Shifrlangan ma'lumot ochilmadi — sahifani yangilab, qayta urinib ko'ring", "expired");
  if (typeof secret !== "string" || secret.length > 600 || !Number.isInteger(port) || !Number.isFinite(at)) throw bad();
  if (Math.abs(Date.now() - at) > SECRET_MS) throw fault("So'rov muddati o'tgan — qayta urinib ko'ring (kompyuterlar soati to'g'riligini tekshiring)", "expired");
  for (const [k, t] of used) if (Date.now() - t > 3 * SECRET_MS) used.delete(k);
  const raw = Buffer.from(secret, "base64"), id = sha(raw);
  if (used.has(id)) throw fault("Bu so'rov avval ishlatilgan — parolni qayta kiriting", "expired");
  let x;
  // Manzil shifrga bog'langan (label): parolni boshqa manzilga yo'naltirib bo'lmaydi. Xato matni umumiy — JSON.parse xabarida parol parchasi bo'ladi
  try {
    x = JSON.parse(privateDecrypt({ key: keyPair().key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256", oaepLabel: Buffer.from(`insof1|${host}|${port}|${tls ? 1 : 0}|${kind}|${at}`, "utf8") }, raw).toString("utf8"));
  } catch { throw bad(); }
  if (!x || typeof x !== "object") throw bad();
  used.set(id, Date.now());
  const str = (v) => (typeof v === "string" ? v : "");
  return { user: str(x.user), pass: str(x.pass), url: str(x.url) };
}

/* ───────────── HTTP (Digest / Basic) ───────────── */

const md5 = (s) => createHash("md5").update(s).digest("hex");
/** Tushunarli matn va kod bilan xato. Kodlar: auth, locked, offline, unsupported, duplicate, expired */
const fault = (message, code, extra) => Object.assign(new Error(message), { code, known: true, ...extra });
const XML_MAX = 512 * 1024;
const NET = new Set(["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "EHOSTDOWN", "ENETUNREACH", "ETIMEDOUT", "ENOTFOUND", "EPIPE", "ENETDOWN"]);

function request(url, { method = "GET", headers = {}, body, timeout = 8000, max = XML_MAX } = {}) {
  return new Promise((ok, fail) => {
    const u = new URL(url);
    const silent = () => fault("Qurilma javob bermadi", "offline");
    const stop = (e) => {
      clearTimeout(hard);
      fail(e.known ? e : NET.has(e.code) ? fault("Qurilma javob bermadi", "offline", { net: e.code })
        : u.protocol === "https:" ? fault("HTTPS ulanish o'rnatilmadi — port va HTTPS belgisini tekshiring", "offline") : fault("Qurilma tushunarsiz javob berdi", "offline"));
    };
    const req = (u.protocol === "https:" ? https : http).request(u, {
      method, headers: body ? { "Content-Length": Buffer.byteLength(body), ...headers } : headers,
      // Registratorlarning HTTPS sertifikati o'zi imzolagan bo'ladi (faqat ichki tarmoq); ERP uchun fetch ishlatiladi
      rejectUnauthorized: false,
    }, (res) => {
      const parts = [];
      let size = 0;
      res.on("data", (c) => { size += c.length; if (size > max) req.destroy(fault("Javob juda katta", "unsupported", { big: true })); else parts.push(c); });
      res.on("end", () => { clearTimeout(hard); ok({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }); });
      res.on("error", stop);
    });
    // Tomchilab javob beradigan qurilma so'rovni cheksiz ushlab turmasin
    const hard = setTimeout(() => req.destroy(silent()), timeout * 3);
    req.setTimeout(timeout, () => req.destroy(silent()));
    req.on("error", stop);
    req.end(body);
  });
}
const text = (r) => r.body.toString("utf8");

export function digestHeader(challenge, method, uri, user, pass, cnonce = randomBytes(8).toString("hex")) {
  const p = {};
  for (const m of challenge.matchAll(/(\w+)=(?:"([^"]*)"|([^\s,]+))/g)) p[m[1].toLowerCase()] = m[2] ?? m[3];
  const algo = (p.algorithm || "MD5").toUpperCase();
  const h = algo.startsWith("SHA-256") ? (s) => createHash("sha256").update(s).digest("hex") : md5;
  const ha0 = h(`${user}:${p.realm}:${pass}`), ha1 = algo.endsWith("-SESS") ? h(`${ha0}:${p.nonce}:${cnonce}`) : ha0, ha2 = h(`${method}:${uri}`);
  const qop = p.qop?.split(",").map((x) => x.trim()).includes("auth") ? "auth" : null;
  const nc = "00000001";
  const response = qop ? h(`${ha1}:${p.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : h(`${ha1}:${p.nonce}:${ha2}`);
  return `Digest username="${String(user).replace(/["\\]/g, "\\$&")}", realm="${p.realm}", nonce="${p.nonce}", uri="${uri}", response="${response}"`
    + (p.algorithm ? `, algorithm=${p.algorithm}` : "") + (qop ? `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"` : "") + (p.opaque ? `, opaque="${p.opaque}"` : "");
}

const authError = (message = "Login yoki parol noto'g'ri", code = "auth", until = null) => fault(message, code, { auth: true, until });
/** Hikvision rad javobida (userCheck) hisob qulfi va qolgan urinishlar soni keladi */
function refused(r) {
  const x = text(r).slice(0, 8000), num = (k) => { const v = tag(x, k); return v && /^\d+$/.test(v) ? Number(v) : null; };
  if (/^lock(ed)?$/i.test(tag(x, "lockStatus") ?? "")) {
    const s = num("unlockTime") || 30 * 60;
    return authError(`Hisob qulflangan, ${Math.ceil(s / 60)} daqiqadan keyin urinib ko'ring`, "locked", Date.now() + s * 1000);
  }
  const left = num("retryLoginTime");
  return r.status === 401 ? authError(left ? `Login yoki parol noto'g'ri. Yana ${left} marta xato kiritilsa, hisob qulflanadi` : undefined) : null;
}

/**
 * Parolli so'rov. Noto'g'ri parolda darhol to'xtaydi: registrator 5–7 xato urinishdan keyin hisobni qulflaydi.
 * Parol qabul qilingandan keyingi 403 — huquq yo'qligi, parol xatosi emas: javob qaytariladi (`authed: true`).
 */
async function authed(dev, uri, opt = {}) {
  const url = `${dev.https ? "https" : "http"}://${dev.host}:${dev.port}${uri}`;
  const method = opt.method || "GET";
  const first = await request(url, opt);
  if (first.status !== 401) return first;
  const lock = refused(first);
  if (lock.code === "locked") throw lock; // parol umuman yuborilmaydi
  const ch = [first.headers["www-authenticate"]].flat().filter(Boolean).join(", ");
  const digests = ch.split(/(?=\bDigest\s)/i).filter((x) => /^Digest\s/i.test(x));
  const digest = digests.find((x) => !/algorithm="?SHA/i.test(x)) ?? digests[0];
  let auth;
  if (digest) auth = digestHeader(digest, method, uri, dev.user, dev.pass);
  else if (!ch && opt.wsse) throw authError(); // ONVIF: parol so'rov ichida yuborilgan edi
  else if (/basic/i.test(ch) && dev.https) auth = "Basic " + Buffer.from(`${dev.user}:${dev.pass}`).toString("base64");
  else throw fault("Qurilma parolni himoyasiz (Basic) so'rayapti — qurilmada Digest yoki HTTPS'ni yoqing", "unsupported");
  // Sarlavha latin1 da ketadi: kirill login UTF-8 baytlari bilan yuboriladi
  const r = await request(url, { ...opt, headers: { ...opt.headers, Authorization: Buffer.from(auth, "utf8").toString("latin1") } });
  const e = r.status === 401 || r.status === 403 ? refused(r) : null;
  if (e) throw e;
  return Object.assign(r, { authed: true });
}

/* ───────────── XML (registrator javoblari uchun yetarli) ───────────── */

const unxml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** `<nom …>…</nom>` bo'laklari (nomlar fazosi belgisi bilan ham). indexOf bilan: katta yoki buzilgan javobda ham chiziqli vaqt */
export function tags(xml, name) {
  const out = [];
  /** `from` dan keyingi ochuvchi (yopuvchi) teg nomi o'rni */
  const next = (from, close) => {
    for (let i = xml.indexOf(name, from); i >= 0; i = xml.indexOf(name, i + 1)) {
      if (!/[\s>/]/.test(xml[i + name.length] ?? "")) continue;
      let b = i - 1;
      if (xml[b] === ":") { const min = b - 40; b--; while (b > min && /[\w-]/.test(xml[b])) b--; }
      if (close ? xml[b] === "/" && xml[b - 1] === "<" : xml[b] === "<") return { at: i, start: close ? b - 1 : b };
    }
    return null;
  };
  for (let i = 0; ;) {
    const o = next(i, false);
    const gt = o ? xml.indexOf(">", o.at) : -1;
    if (gt < 0) return out;
    if (xml[gt - 1] === "/") { i = gt; continue; }
    const c = next(gt, true);
    if (!c) return out;
    out.push({ attr: xml.slice(o.at + name.length, gt), text: xml.slice(gt + 1, c.start) });
    i = c.at;
  }
}
export const tag = (xml, name) => { const t = tags(xml, name)[0]; return t ? unxml(t.text.trim()) : null; };

/* ───────────── Brendlar ───────────── */

const rtspBase = (d) => `rtsp://${encodeURIComponent(d.user)}:${encodeURIComponent(d.pass)}@${d.host}:${d.rtspPort || 554}`;

/** Registrator soatidagi «devor vaqti»: 2026-12-25T15:00:00 → bo'laklar (yil, oy, …) */
const wallParts = (ms) => new Date(ms).toISOString().slice(0, 19).split(/[-T:]/);
/** Shu matnning registrator soatidagi ms qiymati (mintaqa belgisi hisobga olinmaydi) */
const wallMs = (t) => { const m = String(t ?? "").match(/^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)/); return m ? Date.parse(`${m[1]}T${m[2]}Z`) : NaN; };

/** Qurilma haqida ulanishda bilib olinganlar (faqat xotirada): oqimlar, PTZ, xotira */
const mem = (d) => d.mem ??= {};
const FRESH = 30 * 60_000;
const noRight = (what) => fault(`Login va parol to'g'ri, lekin bu hisobda huquq yetarli emas — qurilmada ${what} huquqini bering`, "unsupported");

/** Har brend: probe() → modeli yoki null; channels() → [{ch, name, online}]; details() — PTZ va xotira; info(); rtsp(); shotUri(); records() */
const hikvision = {
  label: "Hikvision",
  async probe(d) {
    const r = await authed(d, "/ISAPI/System/deviceInfo"), m = mem(d), x = text(r);
    // Parol qabul qilindi, lekin faqat ko'rish huquqi bor: model realm'dan olinadi
    if (r.status === 403 && r.authed) { m.device = {}; return m.realm || "Hikvision"; }
    if (r.status !== 200 || !/<(?:\w+:)?DeviceInfo/.test(x)) return null;
    m.device = { serial: tag(x, "serialNumber") || undefined, firmware: [tag(x, "firmwareVersion"), tag(x, "firmwareReleasedDate")].filter(Boolean).join(" ") || undefined, type: tag(x, "deviceType") || "" };
    return tag(x, "model") || m.realm || "Hikvision";
  },
  async channels(d) {
    const m = mem(d);
    let denied = false;
    const get = async (uri) => {
      let r;
      try { r = await authed(d, uri); } catch (e) { if (e.big) return ""; throw e; }
      if (r.status === 403 && r.authed && !/notSupport/i.test(text(r))) denied = true;
      return r.status === 200 ? text(r) : "";
    };
    const out = new Map();
    const video = tags(await get("/ISAPI/Security/adminAccesses"), "AdminAccessProtocol").find((x) => tag(x.text, "protocol") === "RTSP");
    d.rtspPort = d.rtspSet || Number(video && tag(video.text, "portNo")) || d.rtspPort || 554;
    // Oqimlar tafsiloti: 101 — 1-kanal asosiy, 102 — kichik, 1001 — 10-kanal asosiy
    if (!m.streams || Date.now() - m.streamsAt > FRESH) {
      const streams = new Map();
      for (const { text: c } of tags(await get("/ISAPI/Streaming/channels"), "StreamingChannel")) {
        const id = Number(tag(c, "id")), ch = Math.floor(id / 100), kind = { 1: "main", 2: "sub" }[id % 100];
        if (!ch || !kind || tag(c, "enabled") === "false") continue;
        const v = tags(c, "Video")[0]?.text ?? "", a = tag(tags(c, "Audio")[0]?.text ?? "", "enabled");
        const s = streams.get(ch) ?? { main: null, sub: null, audio: null, name: null };
        s[kind] = { codec: tag(v, "videoCodecType") || "", width: Number(tag(v, "videoResolutionWidth")) || 0, height: Number(tag(v, "videoResolutionHeight")) || 0 };
        if (a) s.audio = s.audio || a === "true";
        s.name ||= tag(c, "channelName");
        streams.set(ch, s);
      }
      if (streams.size || !m.streams) m.streams = streams;
      m.streamsAt = Date.now();
    }
    // Analog kirishlar (DVR) yoki yakka kamera
    for (const { text: c } of tags(await get("/ISAPI/System/Video/inputs/channels"), "VideoInputChannel")) {
      const ch = Number(tag(c, "id"));
      if (ch && tag(c, "videoInputEnabled") !== "false") out.set(ch, { ch, name: tag(c, "name") || `Kamera ${ch}`, online: !/NO\s*VIDEO/i.test(tag(c, "resDesc") || "") });
    }
    // NVR'ga tarmoqdan ulangan kameralar
    const online = new Map(tags(await get("/ISAPI/ContentMgmt/InputProxy/channels/status"), "InputProxyChannelStatus").map(({ text: c }) => [Number(tag(c, "id")), tag(c, "online") === "true"]));
    m.proxy = new Set();
    for (const { text: c } of tags(await get("/ISAPI/ContentMgmt/InputProxy/channels"), "InputProxyChannel")) {
      const ch = Number(tag(c, "id")), src = tags(c, "sourceInputPortDescriptor")[0]?.text ?? "";
      if (!ch) continue;
      m.proxy.add(ch);
      out.set(ch, { ch, name: tag(c, "name") || `Kamera ${ch}`, online: online.get(ch) ?? null, source: tag(src, "ipAddress") || undefined, sourceSerial: tag(src, "serialNumber") || undefined });
    }
    m.type = hikType(m.device?.type, d.model, m.proxy.size > 0);
    // Kanal ro'yxati berilmasa (yakka kamera yoki huquqi kam hisob) — oqimlar ro'yxatidan, u ham yopiq bo'lsa odam ko'rsatgan kanal
    if (!out.size) for (const [ch, s] of m.streams) out.set(ch, { ch, name: s.name || `Kamera ${ch}`, online: m.type === "camera" ? true : null });
    if (!out.size && denied) {
      if (!d.only?.length) throw noRight("kameralarni ko'rish");
      for (const ch of d.only) out.set(ch, { ch, name: `Kamera ${ch}`, online: null });
    }
    d.serial = m.device?.serial ?? d.serial;
    return [...out.values()].sort((a, b) => a.ch - b.ch);
  },
  /** PTZ va xotira (disk, SD karta): faqat qurilma tasdiqlasa true */
  async details(d, channels) {
    const m = mem(d), until = Date.now() + 8000;
    const st = await authed(d, "/ISAPI/ContentMgmt/Storage"), sx = text(st);
    const disks = [...tags(sx, "hdd"), ...tags(sx, "nas")].filter((x) => Number(tag(x.text, "capacity")) > 0 && !/error|notexist|unformatted/i.test(tag(x.text, "status") ?? ""));
    m.archive = st.status === 200 ? disks.length > 0 : m.type === "camera" && (st.status === 404 || /notSupport/i.test(sx)) ? false : null;
    m.ptz ??= new Map();
    await pool(channels.filter((c) => c.online !== false && !m.ptz.get(c.ch)), 3, async ({ ch }) => {
      if (Date.now() > until) return;
      let all = true;
      for (const base of ptzBases(d, ch)) {
        const r = await authed(d, `${base}/capabilities`), x = text(r);
        if (r.status === 200 && /<(?:\w+:)?Continuous(PanTilt|Zoom)Space/.test(x)) return void m.ptz.set(ch, base);
        if (r.status !== 200 && r.status !== 404 && !/notSupport/i.test(x)) all = false; // rad sababi noma'lum (masalan huquq yo'q)
      }
      m.ptz.set(ch, all ? false : null);
    });
  },
  info(d, ch) {
    const m = mem(d), s = m.streams?.get(ch), p = m.ptz?.get(ch);
    return { main: s?.main ?? null, sub: s?.sub ?? null, ptz: p ? true : p ?? null, audio: s?.audio ?? null, archive: m.archive ?? null };
  },
  /** Kichik oqim o'chirilgan bo'lsa asosiysi olinadi. `alt` — eski dasturli qurilmalardagi boshqa yo'llar */
  rtsp(d, ch, main, alt = d.mem?.alt?.get(ch) ?? 0) {
    const s = d.mem?.streams?.get(ch), big = main || (!!s && !s.sub), id = `${ch}0${big ? 1 : 2}`;
    return rtspBase(d) + [`/Streaming/Channels/${id}`, `/ISAPI/Streaming/channels/${id}`, `/h264/ch${ch}/${big ? "main" : "sub"}/av_stream`][alt];
  },
  // Uchinchi yo'l faqat yakka kamerada: registrator notanish yo'lga boshqa kanalni berib yuborishi mumkin
  alts: (d) => (d.mem?.type === "camera" ? 2 : 1),
  shotUri: (ch) => `/ISAPI/Streaming/channels/${ch}01/picture`,
  clock: async (d) => tag((await authed(d, "/ISAPI/System/time")).body.toString("utf8"), "localTime"),
  // Registrator vaqtni mahalliy soatda kutadi (oxiridagi Z shunchaki shakl)
  playback: (d, ch, from, to) => { const f = (ms) => { const [y, m, k, h, i, s] = wallParts(ms); return `${y}${m}${k}T${h}${i}${s}Z`; }; return `${rtspBase(d)}/Streaming/tracks/${ch}01?starttime=${f(from)}&endtime=${f(to)}`; },
  /** Yozuv bo'laklari [boshi, oxiri] — registrator soatida, ms */
  async records(d, ch, from, to) {
    const f = (ms) => new Date(ms).toISOString().slice(0, 19) + "Z", id = `{${randomUUID().toUpperCase()}}`, out = [];
    let list = "trackList";
    for (let pos = 0, page = 0; page < 80; page++) {
      const ask = () => authed(d, "/ISAPI/ContentMgmt/search", {
        method: "POST", headers: { "Content-Type": "application/xml" }, timeout: 15_000,
        body: `<?xml version="1.0" encoding="utf-8"?><CMSearchDescription><searchID>${id}</searchID><${list}><trackID>${ch}01</trackID></${list}><timeSpanList><timeSpan><startTime>${f(from)}</startTime><endTime>${f(to)}</endTime></timeSpan></timeSpanList><maxResults>40</maxResults><searchResultPostion>${pos}</searchResultPostion><metadataList><metadataDescriptor>//recordType.meta.std-cgi.com</metadataDescriptor></metadataList></CMSearchDescription>`,
      });
      let r = await ask();
      if (r.status === 400 && !page) { list = "trackIDList"; r = await ask(); } // ayrim dasturlarda ro'yxat nomi boshqacha
      const x = text(r);
      if (r.status === 403 && !/notSupport/i.test(x)) throw noRight("yozuvlarni ko'rish");
      if (r.status !== 200) throw fault("Bu qurilma yozuvlar ro'yxatini bermaydi", "unsupported");
      const items = tags(x, "searchMatchItem");
      for (const { text: i } of items) out.push([wallMs(tag(i, "startTime")), wallMs(tag(i, "endTime"))]);
      pos += items.length;
      if (!items.length || tag(x, "responseStatusStrg") !== "MORE") break;
    }
    return out;
  },
  async ptz(d, ch, pan, tilt, zoom) {
    const known = mem(d).ptz?.get(ch);
    if (known === false) throw fault("Bu kamera burilmaydi (PTZ yo'q)", "unsupported");
    for (const base of known ? [known] : ptzBases(d, ch)) {
      const r = await authed(d, `${base}/continuous`, { method: "PUT", headers: { "Content-Type": "application/xml" }, timeout: 4000, body: `<?xml version="1.0" encoding="UTF-8"?><PTZData><pan>${pan}</pan><tilt>${tilt}</tilt><zoom>${zoom}</zoom></PTZData>` });
      if (r.status === 200) return;
      if (r.status === 403 && !/notSupport/i.test(text(r))) throw noRight("kamerani burish (PTZ)");
    }
    throw fault("Kamera burish buyrug'ini qabul qilmadi", "unsupported");
  },
};
/** NVR orqali ulangan kamerada buyruq registratorning o'zidan o'tadi */
function ptzBases(d, ch) {
  const m = mem(d), own = `/ISAPI/PTZCtrl/channels/${ch}`, proxy = `/ISAPI/ContentMgmt/PTZCtrlProxy/channels/${ch}`;
  return m.proxy?.has(ch) || (m.type === "nvr" && !m.proxy?.size) ? [proxy, own] : [own];
}
export function hikType(deviceType, model, proxied) {
  if (/NVR/i.test(deviceType ?? "")) return "nvr";
  if (/DVR|HVR/i.test(deviceType ?? "")) return "dvr";
  if (/^i?DS-[789]\d{3}\w*N/i.test(model ?? "")) return "nvr";
  if (/^i?DS-[789]\d{3}\w*H/i.test(model ?? "")) return "dvr";
  if (/^i?DS-2/i.test(model ?? "") || /^IP/i.test(deviceType ?? "")) return "camera";
  return proxied ? "nvr" : "camera";
}

const dahua = {
  label: "Dahua",
  async probe(d) {
    const r = await authed(d, "/cgi-bin/magicBox.cgi?action=getSystemInfo");
    const x = text(r);
    if (r.status === 403 && r.authed) { mem(d).device = {}; return "Dahua"; }
    if (r.status !== 200 || !/serialNumber=/i.test(x)) return null;
    mem(d).device = { serial: x.match(/serialNumber=(.*)/i)[1].trim() || undefined };
    return x.match(/(?:updateSerial|deviceType)=(.+)/)?.[1].trim() || "Dahua";
  },
  async channels(d) {
    const r = await authed(d, "/cgi-bin/configManager.cgi?action=getConfig&name=ChannelTitle");
    if (r.status === 403) throw noRight("kameralarni ko'rish");
    const m = mem(d);
    const names = [...r.body.toString("utf8").matchAll(/ChannelTitle\[(\d+)\]\.Name=(.*)/g)].map((m) => ({ ch: Number(m[1]) + 1, name: m[2].trim() || `Kamera ${Number(m[1]) + 1}` }));
    const conf = await authed(d, "/cgi-bin/configManager.cgi?action=getConfig&name=RTSP");
    d.rtspPort = d.rtspSet || Number(text(conf).match(/RTSP\.Port=(\d+)/)?.[1]) || d.rtspPort || 554;
    d.serial = m.device?.serial ?? d.serial;
    m.type = /NVR/i.test(d.model) ? "nvr" : /DVR|XVR|CVR/i.test(d.model) ? "dvr" : names.length > 1 ? "nvr" : "camera";
    if (!m.streams || Date.now() - m.streamsAt > FRESH) {
      m.streams = new Map(); m.streamsAt = Date.now();
      const enc = await authed(d, "/cgi-bin/configManager.cgi?action=getConfig&name=Encode").catch((e) => { if (e.big) return null; throw e; });
      const val = new Map([...(enc?.status === 200 ? text(enc) : "").matchAll(/Encode\[(\d+)\]\.(Main|Extra)Format\[0\]\.(\w+(?:\.\w+)?)=(.*)/g)].map((x) => [`${Number(x[1]) + 1}.${x[2]}.${x[3]}`, x[4].trim()]));
      for (const { ch } of names) {
        const one = (k) => (val.has(`${ch}.${k}.Video.Compression`) && val.get(`${ch}.${k}.VideoEnable`) !== "false" ? { codec: val.get(`${ch}.${k}.Video.Compression`), width: Number(val.get(`${ch}.${k}.Video.Width`)) || 0, height: Number(val.get(`${ch}.${k}.Video.Height`)) || 0 } : null);
        const a = val.get(`${ch}.Main.AudioEnable`);
        if (one("Main")) m.streams.set(ch, { main: one("Main"), sub: one("Extra"), audio: a ? a === "true" : null });
      }
    }
    // Ulangan-ulanmaganini hamma model ham bermaydi — bo'lmasa noma'lum (null)
    const st = new Map();
    try {
      const s = await authed(d, "/cgi-bin/api/LogicDeviceManager/getCameraState", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ uniqueChannels: [-1] }) });
      for (const x of JSON.parse(s.body.toString("utf8")).states ?? []) st.set(x.channel + 1, x.connectionState === "Connected" ? true : x.connectionState === "Empty" ? "empty" : false);
    } catch (e) { if (e.auth) throw e; }
    return names.filter((c) => st.get(c.ch) !== "empty").map((c) => ({ ...c, online: st.get(c.ch) ?? null }));
  },
  info(d, ch) { const s = mem(d).streams?.get(ch); return { main: s?.main ?? null, sub: s?.sub ?? null, ptz: null, audio: s?.audio ?? null, archive: null }; },
  rtsp(d, ch, main) { const s = d.mem?.streams?.get(ch); return `${rtspBase(d)}/cam/realmonitor?channel=${ch}&subtype=${main || (s && !s.sub) ? 0 : 1}`; },
  shotUri: (ch) => `/cgi-bin/snapshot.cgi?channel=${ch}`,
  clock: async (d) => (await authed(d, "/cgi-bin/global.cgi?action=getCurrentTime")).body.toString("utf8").match(/result\s*=\s*(.+)/)?.[1].trim(),
  playback: (d, ch, from, to) => { const f = (ms) => wallParts(ms).join("_"); return `${rtspBase(d)}/cam/playback?channel=${ch}&subtype=0&starttime=${f(from)}&endtime=${f(to)}`; },
  async records(d, ch, from, to) {
    const get = async (q) => { const r = await authed(d, `/cgi-bin/mediaFileFind.cgi?action=${q}`, { timeout: 15_000 }); return r.status === 200 ? text(r) : ""; };
    const f = (ms) => encodeURIComponent(new Date(ms).toISOString().slice(0, 19).replace("T", " ")), out = [];
    const id = (await get("factory.create")).match(/result=(\d+)/)?.[1];
    if (!id) throw fault("Bu qurilma yozuvlar ro'yxatini bermaydi", "unsupported");
    try {
      if (!/OK/i.test(await get(`findFile&object=${id}&condition.Channel=${ch}&condition.StartTime=${f(from)}&condition.EndTime=${f(to)}`))) return out;
      for (let page = 0; page < 80; page++) {
        const x = await get(`findNextFile&object=${id}&count=100`), n = Number(x.match(/found=(\d+)/)?.[1]) || 0;
        const at = (k) => new Map([...x.matchAll(new RegExp(`items\\[(\\d+)\\]\\.${k}=(.+)`, "g"))].map((m) => [m[1], wallMs(m[2].trim())]));
        const end = at("EndTime");
        for (const [i, a] of at("StartTime")) out.push([a, end.get(i)]);
        if (n < 100) break;
      }
    } finally { for (const q of ["close", "destroy"]) await get(`${q}&object=${id}`).catch(() => {}); }
    return out;
  },
};

/** ONVIF: brendi noma'lum qurilmalar. Parol WS-Security digest bilan (ochiq yuborilmaydi). */
async function onvifCall(d, uri, body, skew = 0, strict = true) {
  const nonce = randomBytes(16), created = new Date(Date.now() + skew).toISOString();
  const digest = createHash("sha1").update(Buffer.concat([nonce, Buffer.from(created + d.pass)])).digest("base64");
  const wsse = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss";
  const head = d.user ? `<s:Header><Security s:mustUnderstand="1" xmlns="${wsse}-wssecurity-secext-1.0.xsd"><UsernameToken><Username>${esc(d.user)}</Username><Password Type="${wsse}-username-token-profile-1.0#PasswordDigest">${digest}</Password><Nonce>${nonce.toString("base64")}</Nonce><Created xmlns="${wsse}-wssecurity-utility-1.0.xsd">${created}</Created></UsernameToken></Security></s:Header>` : "";
  const r = await authed(d, uri, {
    wsse: !!d.user, method: "POST", headers: { "Content-Type": "application/soap+xml; charset=utf-8" },
    body: `<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">${head}<s:Body>${body}</s:Body></s:Envelope>`,
  });
  const x = r.body.toString("utf8");
  if ((strict && r.status === 403) || /NotAuthorized|Sender not authorized/i.test(x)) throw authError();
  return r.status === 200 ? x : "";
}
const TDS = 'xmlns="http://www.onvif.org/ver10/device/wsdl"', TRT = 'xmlns="http://www.onvif.org/ver10/media/wsdl"', TT = 'xmlns:tt="http://www.onvif.org/ver10/schema"';
const pathOf = (u) => { const x = new URL(u); return x.pathname + x.search; };
const MEDIA2 = "http://www.onvif.org/ver20/media/wsdl";
async function mediaChannels(d, media, v2) {
  const ns = v2 ? `xmlns="${MEDIA2}"` : TRT;
  const body = v2 ? `<GetProfiles ${ns}><Type>All</Type></GetProfiles>` : `<GetProfiles ${ns}/>`;
  const profiles = tags(await onvifCall(d, media, body, d.skew), "Profiles");
  const bySource = new Map();
  for (const p of profiles) {
    const token = p.attr.match(/token=["']([^"']+)["']/)?.[1];
    const src = tag(p.text, "SourceToken") || (v2 && tag(p.text, "VideoSourceToken"));
    if (!token || !src) continue;
    const enc = tags(p.text, v2 ? "VideoEncoder" : "VideoEncoderConfiguration")[0]?.text || "";
    const width = Number(tag(enc, "Width")) || 0;
    if (!bySource.has(src)) bySource.set(src, []);
    bySource.get(src).push({ token: unxml(token), width, height: Number(tag(enc, "Height")) || 0, codec: tag(enc, "Encoding") || "", audio: /<(?:[\w-]+:)?AudioEncoder/.test(p.text) });
  }
  const uris = {}, streams = new Map();
  const out = [];
  let ch = 0;
  for (const list of bySource.values()) {
    ch++;
    list.sort((a, b) => b.width - a.width);
    const uri = async (token) => {
      const setup = v2 ? "<Protocol>RTSP</Protocol>" : `<StreamSetup><tt:Stream>RTP-Unicast</tt:Stream><tt:Transport><tt:Protocol>RTSP</tt:Protocol></tt:Transport></StreamSetup>`;
      const body = `<GetStreamUri ${ns} ${TT}>${setup}<ProfileToken>${esc(token)}</ProfileToken></GetStreamUri>`;
      const value = tag(await onvifCall(d, media, body, d.skew), "Uri");
      return /^rtsps?:\/\//i.test(value) && URL.canParse(value) ? value : null;
    };
    const main = await uri(list[0].token);
    if (!main) continue;
    uris[ch] = { main, sub: list.length > 1 ? await uri(list[1].token) || main : main };
    const one = (x) => (x?.width ? { codec: x.codec, width: x.width, height: x.height } : null);
    streams.set(ch, { main: one(list[0]), sub: one(list[1]), audio: list[0].audio });
    out.push({ ch, name: `Kamera ${ch}`, online: null });
  }
  Object.assign(mem(d), { streams, type: out.length > 1 ? "nvr" : "camera" });
  return { out, uris };
}
const onvif = {
  label: "ONVIF",
  async probe(d) {
    const t = await onvifCall({ ...d, user: "" }, "/onvif/device_service", `<GetSystemDateAndTime ${TDS}/>`, 0, false);
    if (!/GetSystemDateAndTimeResponse/.test(t)) return null;
    const utc = tag(t, "UTCDateTime") || "";
    const n = (k) => Number(tag(utc, k) ?? NaN);
    const at = Date.UTC(n("Year"), n("Month") - 1, n("Day"), n("Hour"), n("Minute"), n("Second"));
    d.skew = Number.isFinite(at) ? at - Date.now() : 0; // registrator soati noto'g'ri bo'lsa ham parol qabul qilinsin
    // Faqat ko'rish huquqi bor hisobga model berilmasligi mumkin (403) — bu parol xatosi emas
    const i = await onvifCall(d, "/onvif/device_service", `<GetDeviceInformation ${TDS}/>`, d.skew, false);
    mem(d).device = { serial: tag(i, "SerialNumber") || undefined, firmware: tag(i, "FirmwareVersion") || undefined };
    return [tag(i, "Manufacturer"), tag(i, "Model")].filter(Boolean).join(" ") || "ONVIF qurilma";
  },
  async channels(d) {
    // Media1 va Media2 da kanallar tartibi har xil bo'lishi mumkin: birinchi ulanishda (0) ishlagani saqlanadi va keyin almashmaydi,
    // aks holda kamera nomlari boshqa tasvirga o'tib ketadi. 1.2 va undan oldin faqat Media1 bo'lgan.
    const saved = d.media ?? 1;
    const call = (body) => onvifCall(d, "/onvif/device_service", body, d.skew);
    let firstError;
    if (saved !== 2) try {
      const cap = await call(`<GetCapabilities ${TDS}><Category>Media</Category></GetCapabilities>`);
      const addr = tag(tag(cap, "Media") || "", "XAddr");
      const { out, uris } = await mediaChannels(d, addr ? pathOf(addr) : "/onvif/media_service", false);
      if (out.length) { d.uris = uris; d.media = 1; }
      if (out.length || saved === 1) return out;
    } catch (e) {
      if (e.auth || saved === 1) throw e;
      firstError = e;
    }
    const services = await call(`<GetServices ${TDS}><IncludeCapability>false</IncludeCapability></GetServices>`);
    const media2 = tags(services, "Service").find(({ text }) => tag(text, "Namespace") === MEDIA2);
    const addr = media2 && tag(media2.text, "XAddr");
    if (!addr) throw firstError || fault("ONVIF video profili topilmadi. Media xizmati va ko'rish huquqini tekshiring", "unsupported");
    const { out, uris } = await mediaChannels(d, pathOf(addr), true);
    if (!out.length) throw fault("Media2 orqali RTSP oqimi topilmadi", "unsupported");
    d.uris = uris;
    d.media = 2;
    return out;
  },
  info: dahua.info,
  rtsp(d, ch, main) {
    const u = new URL(d.uris?.[ch]?.[main ? "main" : "sub"]);
    u.hostname = d.host; // ayrim qurilmalar ichki (boshqa) manzilni qaytaradi
    u.username = encodeURIComponent(d.user); u.password = encodeURIComponent(d.pass);
    return u.toString();
  },
};

/** Qo'lda kiritilgan RTSP havola */
const rtsp = { label: "RTSP", probe: async () => "RTSP havola", channels: async (d) => [{ ch: 1, name: d.name || "Kamera", online: null }], rtsp: (d) => d.url };

const NO_INFO = { main: null, sub: null, ptz: null, audio: null, archive: null };
export const BRANDS = { hikvision, dahua, onvif, rtsp };

/** Brendni aniqlash: avval parolsiz (manzil bormi), parol faqat mos brendga bir marta yuboriladi. */
export async function identify(d) {
  if (d.kind === "rtsp") return "RTSP havola";
  const plain = async (uri, opt) => { try { return await request(`${d.https ? "https" : "http"}://${d.host}:${d.port}${uri}`, { timeout: 5000, ...opt }); } catch (e) { return { status: 0, error: e, headers: {}, body: Buffer.alloc(0) }; } };
  const hik = await plain("/ISAPI/System/deviceInfo");
  if (hik.status === 0) throw hik.error.message.startsWith("HTTPS") ? hik.error : fault(isLan(d.host) && d.host !== "127.0.0.1" && outside(d.host) ? farText(d.host) : `${d.host}:${d.port} javob bermadi — manzil va portni tekshiring`, "offline");
  if (!d.https && hik.status >= 300 && hik.status < 400 && /^https:/i.test(hik.headers.location ?? "")) throw fault("Qurilma faqat HTTPS orqali ishlaydi — HTTPS'ni belgilab, portni (odatda 443) kiriting", "unsupported");
  const sign = signature(hik);
  if (sign.model) mem(d).realm = sign.model;
  const known = d.kind && BRANDS[d.kind] ? [d.kind] : [];
  if (!known.length) {
    if (sign.kind === "hikvision") known.push("hikvision");
    else {
      const none = await plain(`/yoq-${randomBytes(4).toString("hex")}`); // hamma yo'lga 401 beradigan qurilma brendni aldamasin
      const has = (r) => (r.status === 401 || r.status === 200) && r.status !== none.status;
      if (has(hik)) known.push("hikvision");
      else if (sign.kind === "dahua" || has(await plain("/cgi-bin/magicBox.cgi?action=getSystemInfo"))) known.push("dahua");
    }
    known.push("onvif");
  }
  for (const k of known) {
    const model = await BRANDS[k].probe(d);
    if (model) { d.kind = k; d.model = model; return model; }
  }
  throw fault("Qurilma topildi, lekin kamera protokoli aniqlanmadi. Registratorda ONVIF yoki ISAPI yoqilganini tekshiring", "unsupported");
}
/** Parolsiz so'rovga javobdan brend va model: Hikvision realm'ida ko'pincha model yoziladi (realm="DS-2CD1021-I") */
export function signature(r) {
  const realm = String(r.headers["www-authenticate"] ?? "").match(/realm="([^"]*)"/i)?.[1] ?? "";
  if (/^(i?DS-)/i.test(realm)) return { kind: "hikvision", model: realm };
  if (r.status === 401 && (/^(IP Camera\(|Embedded Net DVR|DVRNVRDVS)/i.test(realm) || /hikvision\.com|isapi\.org/i.test(text(r).slice(0, 4000)))) return { kind: "hikvision", model: "" };
  if (/^Login to /i.test(realm)) return { kind: "dahua", model: "" };
  return { kind: null, model: "" };
}

/** Qurilmani to'liq o'qish: brend, model, kanallar va imkoniyatlari. Parol xatosida birinchi javobdayoq to'xtaydi. */
export async function inspect(d) {
  const model = await identify(d), brand = BRANDS[d.kind];
  let channels = await brand.channels(d);
  if (d.only) channels = channels.filter((c) => d.only.includes(c.ch));
  const m = mem(d);
  if (brand.details && !(Date.now() - m.detailsAt < FRESH)) {
    m.detailsAt = Date.now();
    try { await brand.details(d, channels); } catch (e) { if (e.auth) throw e; log("imkoniyatlar o'qilmadi", d.host, e.message); }
  }
  for (const c of channels) c.info = brand.info?.(d, c.ch) ?? { ...NO_INFO };
  return { brand: brand.label, model, type: m.type ?? "camera", serial: m.device?.serial ?? d.serial, firmware: m.device?.firmware, channels };
}

/* ───────────── Tarmoqdan qidirish (faqat sozlash sahifasidagi tugma bosilganda) ───────────── */

const v4 = () => Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === "IPv4" && !i.internal);
const ipNum = (a) => a.split(".").reduce((n, x) => n * 256 + Number(x), 0);
/** Qurilma shu kompyuter tarmoq(lar)idan tashqaridami. SADP boshqa diapazondagi qurilmani ham topadi, lekin unga ulanib bo'lmaydi */
export const outside = (host, cards = v4()) => net.isIPv4(host) && cards.length > 0 && !cards.some((i) => ((ipNum(i.address) ^ ipNum(host)) & ipNum(i.netmask)) === 0);
const farText = (host) => `${host} boshqa tarmoqda, bu kompyuter esa ${v4().map((i) => i.address).join(", ")} da. Kompyuterga ${host.split(".").slice(0, 3).join(".")}.x manzil bering yoki uni qurilma turgan tarmoqqa ulang`;

/** `group` — qurilma javobni guruhning o'ziga (addr:port) yuboradi, so'ragan portga emas: Hikvision SADP shunday */
function multicast(addr, port, payload, parse, group = false, ms = 3000) {
  return new Promise((done) => {
    const found = [], socks = [], cards = v4();
    const open = () => {
      const s = dgram.createSocket({ type: "udp4", reuseAddr: true });
      socks.push(s);
      s.on("message", (m, r) => { try { const x = parse(m, r.address); if (x) found.push(x); } catch { /* begona paket */ } });
      s.on("error", () => { /* bu tarmoq kartasida multicast yo'q yoki port band */ });
      return s;
    };
    const send = () => {
      for (const i of cards) {
        const s = open();
        s.bind(0, i.address, () => { try { s.setMulticastInterface(i.address); s.setMulticastTTL(2); s.send(payload, port, addr, () => {}); } catch { /* shu karta o'tkazib yuboriladi */ } });
      }
    };
    if (group) {
      const s = open();
      s.once("error", send);
      s.bind(port, () => {
        for (const i of cards) try { s.addMembership(addr, i.address); } catch { /* karta multicast'siz */ }
        send();
      });
    } else send();
    setTimeout(() => { for (const s of socks) try { s.close(); } catch { /* yopilgan */ } done(found); }, ms);
  });
}
export const parseSadp = (m, from) => { const x = m.toString("utf8"); const host = tag(x, "IPv4Address"); return host ? { host: host || from, port: Number(tag(x, "HttpPort")) || 80, kind: "hikvision", model: tag(x, "DeviceDescription") || "" } : null; };
export const parseDahua = (m, from) => {
  const i = m.indexOf("{");
  if (i < 0) return null;
  const j = JSON.parse(m.subarray(i, m.lastIndexOf("}") + 1).toString("utf8"));
  const x = j.params?.deviceInfo;
  return x ? { host: x.IPv4Address?.IPAddress || from, port: x.HttpPort || 80, kind: "dahua", model: x.DeviceType || "" } : null;
};
export const parseOnvif = (m) => {
  const addrs = (tag(m.toString("utf8"), "XAddrs") || "").split(/\s+/).filter((a) => /^http:\/\/\d/.test(a));
  if (!addrs.length) return null;
  const u = new URL(addrs[0]);
  const model = decodeURIComponent((tag(m.toString("utf8"), "Scopes") || "").match(/onvif:\/\/www\.onvif\.org\/(?:hardware|name)\/(\S+)/)?.[1] || "");
  return { host: u.hostname, port: Number(u.port) || 80, kind: null, model, onvif: true };
};
function dahuaPacket() {
  const body = Buffer.from(JSON.stringify({ method: "DHDiscover.search", params: { mac: "", uni: 1 } }) + "\n");
  const h = Buffer.alloc(32);
  h[0] = 0x20; h.write("DHIP", 4); h.writeUInt32LE(body.length, 16); h.writeUInt32LE(body.length, 24);
  return Buffer.concat([h, body]);
}
const portOpen = (host, port, ms = 500) => new Promise((ok) => {
  const s = net.connect({ host, port });
  const end = (v) => { s.destroy(); ok(v); };
  s.setTimeout(ms, () => end(false)); s.on("connect", () => end(true)); s.on("error", () => end(false));
});
const isPrivate = (ip) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
/** Dastur faqat ichki tarmoqdagi IPv4 manzilga ulanadi (sayt nomi, loopback, 169.254 va ommaviy manzillar — yo'q). Sinovda bitta istisno. */
export const isLan = (h) => net.isIPv4(h) && (isPrivate(h) || (h === "127.0.0.1" && process.env.INSOF_KAMERA_SINOV_HOST === h));

/** Multicast'ga javob bermagan qurilmalar uchun: o'z /24 tarmog'imizda video porti (554) ochiq manzillar. */
async function sweep() {
  const nets = [...new Set(v4().map((i) => i.address).filter(isPrivate).map((a) => a.split(".").slice(0, 3).join(".")))];
  const own = new Set(v4().map((i) => i.address));
  const hosts = nets.flatMap((n) => Array.from({ length: 254 }, (_, i) => `${n}.${i + 1}`)).filter((h) => !own.has(h));
  const hits = [];
  await pool(hosts, 64, async (h) => { if (await portOpen(h, 554)) hits.push({ host: h, port: 80, kind: null, model: "" }); });
  return hits;
}
async function pool(items, n, fn) {
  const q = [...items];
  await Promise.all(Array.from({ length: Math.min(n, q.length) }, async () => { while (q.length) await fn(q.shift()); }));
}
/** Modeli noma'lumlarga BITTA parolsiz so'rov: 401 javobidagi realm brend va modelni aytadi (hisobni qulflamaydi) */
async function recognize(x) {
  if (x.kind && x.model) return;
  try {
    const s = signature(await request(`http://${x.host}:${x.port}/ISAPI/System/deviceInfo`, { timeout: 3000 }));
    x.kind ||= s.kind; if (s.model) x.model = s.model;
  } catch { /* veb-porti yopiq — manzilning o'zi ko'rsatiladi */ }
}
let searching = null;
export const discover = () => searching ??= search().finally(() => { searching = null; });
async function search() {
  const ws = `<?xml version="1.0" encoding="UTF-8"?><e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:dn="http://www.onvif.org/ver10/network/wsdl"><e:Header><w:MessageID>uuid:${randomUUID()}</w:MessageID><w:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To><w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header><e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>`;
  const sadp = `<?xml version="1.0" encoding="utf-8"?><Probe><Uuid>${randomUUID().toUpperCase()}</Uuid><Types>inquiry</Types></Probe>`;
  const lists = await Promise.all([
    multicast("239.255.255.250", 37020, sadp, parseSadp, true),
    multicast("239.255.255.251", 37810, dahuaPacket(), parseDahua, true),
    multicast("239.255.255.250", 3702, ws, parseOnvif),
    sweep(),
  ]);
  const by = new Map();
  for (const x of lists.flat()) {
    // Javobni tarmoqdagi istalgan qurilma yuboradi: port matn bo'lsa (`80@boshqa-manzil`) so'rov begona manzilga ketardi
    x.port = Number(x.port); x.model = String(x.model ?? "").slice(0, 120);
    if (!isLan(x.host) || !int(x.port, 1, 65535)) continue;
    const o = by.get(x.host);
    if (!o) by.set(x.host, x); else { if (x.kind && !o.kind) o.port = x.port; o.kind ||= x.kind; o.model ||= x.model; o.onvif ||= x.onvif; }
  }
  await pool([...by.values()], 16, async (x) => {
    await recognize(x);
    if (/^i?DS-/i.test(x.model)) x.kind ||= "hikvision"; // boshqa diapazondagi kamera so'rovga javob bermaydi, modeli esa ma'lum
    x.far = outside(x.host) && !(await portOpen(x.host, x.port, 1500)); // marshrut bo'lsa boshqa diapazon ham ochiladi
  });
  // Registratorlar kameralardan oldin tursin: modelida NVR/DVR/XVR yoki Hikvision DS-7/8/9…
  const rec = (x) => /NVR|DVR|XVR|DS-[789]\d{3}|DS-H|DHI?-/i.test(x.model) ? 0 : 1;
  return [...by.values()].map(({ host, port, kind, model, far, onvif: on }) => ({ host, port, kind: kind ?? (on ? "onvif" : null), model, far })).sort((a, b) => rec(a) - rec(b) || a.host.localeCompare(b.host, "en", { numeric: true }));
}

/* ───────────── fMP4 bo'laklash ───────────── */

const u32 = (b, o) => b.readUInt32BE(o);
/** Ichki qutini topish (konteynerlar bo'ylab yo'l bilan) */
function box(b, names) {
  let cur = b;
  for (const n of names) {
    let o = 0, hit = null;
    while (o + 8 <= cur.length) { const s = u32(cur, o); if (s < 8) break; if (cur.toString("latin1", o + 4, o + 8) === n) { hit = cur.subarray(o + 8, o + s); break; } o += s; }
    if (!hit) return null;
    cur = hit;
  }
  return cur;
}
/** Brauzer uchun kodek satri: avc1.4D401E yoki hvc1.1.6.L93.B0 */
export function codecOf(init) {
  const a = init.indexOf("avcC", 0, "latin1");
  if (a > 0) return "avc1." + init.subarray(a + 5, a + 8).toString("hex").toUpperCase();
  const h = init.indexOf("hvcC", 0, "latin1");
  if (h < 0) return null;
  const p = init.subarray(h + 4);
  let c = u32(p, 2), rev = 0;
  for (let i = 0; i < 32; i++) { rev = ((rev << 1) | (c & 1)) >>> 0; c >>>= 1; }
  const cons = [...p.subarray(6, 12)].map((x) => x.toString(16).toUpperCase());
  while (cons.length && cons.at(-1) === "0") cons.pop();
  return ["hvc1", ["", "A", "B", "C"][p[1] >> 6] + (p[1] & 31), rev.toString(16).toUpperCase(), (p[1] & 32 ? "H" : "L") + p[12], ...cons].join(".");
}
/** Ovoz yo'lagi bor bo'lsa brauzerga ikkala kodek aytiladi */
const withAudio = (init) => { const v = codecOf(init); return v && init.indexOf("mp4a", 0, "latin1") > 0 ? `${v},mp4a.40.2` : v; };
/** Bo'lakning video qismi. Video doim 1-yo'lak: faqat ovozdan iborat bo'lakda — null */
function videoTraf(moof) {
  const body = box(moof, ["moof"]);
  for (let o = 0; body && o + 8 <= body.length;) {
    const size = u32(body, o);
    if (size < 8) break;
    if (body.toString("latin1", o + 4, o + 8) === "traf") { const t = body.subarray(o + 8, o + size), h = box(t, ["tfhd"]); if (h && u32(h, 4) === 1) return t; }
    o += size;
  }
  return null;
}
/** Bo'lakdagi video davomiyligi, soniya. Yozuvdagi bo'shliq (kadrlar orasi 2 s dan ko'p) hisobga qo'shilmaydi. */
export function videoSeconds(moof, scale) {
  const traf = videoTraf(moof), tr = traf && box(traf, ["trun"]), tf = traf && box(traf, ["tfhd"]);
  if (!tr) return 0;
  const f = u32(tr, 0) & 0xffffff, n = u32(tr, 4), ff = u32(tf, 0) & 0xffffff, most = 2 * scale;
  const usual = ff & 8 ? u32(tf, 8 + (ff & 1 ? 8 : 0) + (ff & 2 ? 4 : 0)) : 0;
  if (!(f & 0x100)) return n * Math.min(usual, most) / scale;
  const step = 4 * [0x100, 0x200, 0x400, 0x800].filter((x) => f & x).length;
  let sum = 0;
  for (let k = 0, o = 8 + (f & 1 ? 4 : 0) + (f & 4 ? 4 : 0); k < n && o + 4 <= tr.length; k++, o += step) sum += Math.min(u32(tr, o), most);
  return sum / scale;
}
const timescale = (init) => { const h = box(init, ["moov", "trak", "mdia", "mdhd"]); return h ? u32(h, h[0] ? 20 : 12) : 0; };
/** Bo'lak kalit kadrdan boshlanadimi (yangi ko'ruvchi faqat shundan ulana oladi) */
export function startsWithKey(moof) {
  const traf = videoTraf(moof);
  if (!traf) return false;
  const tr = box(traf, ["trun"]), tf = box(traf, ["tfhd"]);
  if (!tr) return false;
  const nonSync = (f) => (f & 0x10000) !== 0;
  const flags = u32(tr, 0) & 0xffffff;
  let o = 8 + (flags & 1 ? 4 : 0);
  if (flags & 4) return !nonSync(u32(tr, o));
  if (flags & 0x400) { o += (flags & 0x100 ? 4 : 0) + (flags & 0x200 ? 4 : 0); return !nonSync(u32(tr, o)); }
  const ff = u32(tf, 0) & 0xffffff;
  if (!(ff & 0x20)) return true;
  const d = 8 + (ff & 1 ? 8 : 0) + (ff & 2 ? 4 : 0) + (ff & 8 ? 4 : 0) + (ff & 0x10 ? 4 : 0);
  return !nonSync(u32(tf, d));
}
/** Oqimdan to'liq bo'laklarni ajratadi: birinchi — boshlang'ich (ftyp+moov), keyin moof+mdat juftlari */
export class Fragmenter {
  buf = Buffer.alloc(0); held = []; inited = false;
  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out = [];
    while (this.buf.length >= 8) {
      const size = u32(this.buf, 0);
      if (size < 8 || size > 16e6) throw new Error("Video oqimi buzilgan");
      if (this.buf.length < size) break;
      const type = this.buf.toString("latin1", 4, 8), b = this.buf.subarray(0, size);
      this.buf = this.buf.subarray(size);
      if (type === "moov") { const data = Buffer.concat([...this.held, b]); this.held = []; this.inited = true; out.push({ init: true, data, codec: withAudio(data) }); }
      else if (type === "mdat") { const data = Buffer.concat([...this.held, b]); const key = startsWithKey(this.held.at(-1) ?? data); this.held = []; out.push({ init: false, data, key }); }
      else if (type === "ftyp" || type === "moof" || type === "styp") this.held.push(b);
    }
    return out;
  }
}

/* ───────────── ERP bilan aloqa ───────────── */

let cfg = null;
let ffmpeg = "ffmpeg";
/** id → { dev, brand, model, type, error, block, channels, rec, … } (`newState`) */
const state = new Map();
const erp = { ok: false, error: "Hali ulanmagan", at: 0 };

async function api(p, { method = "GET", headers = {}, body, timeout = 20_000 } = {}) {
  const r = await fetch(cfg.erp + "/api/kamera/agent/" + p, {
    method, body, headers: { Authorization: `Bearer ${cfg.key}`, ...headers }, redirect: "error", signal: AbortSignal.timeout(timeout),
  });
  if (r.status === 401) throw new Error("ERP bu dasturni tanimadi (uzilgan yoki kalit eskirgan) — ERP'dan yangi o'rnatish faylini oling");
  return r;
}
const refOf = (id, ch) => `${id}:${ch}`;
function find(ref) {
  const i = ref.lastIndexOf(":"), ch = Number(ref.slice(i + 1));
  const s = state.get(ref.slice(0, i));
  return s && !s.block && s.channels.some((c) => c.ch === ch) ? { s, dev: s.dev, brand: BRANDS[s.dev.kind], ch } : null;
}
/** Kamera topilmasa sababini aytadi */
function need(ref) {
  const cam = find(String(ref));
  if (cam) return cam;
  const s = state.get(String(ref).slice(0, String(ref).lastIndexOf(":")));
  throw fault(s?.block ? s.error : "Kamera registratorda topilmadi", s?.block ? s.block.code : "offline");
}
const nameOf = (s) => s.dev.name || s.model || s.dev.host;

const newState = (dev, extra) => ({
  dev, brand: BRANDS[dev.kind]?.label ?? "", model: "", type: undefined, error: "Tekshirilmoqda", channels: [],
  /** Parol rad etilgan: { code, until } — odam to'g'rilaguncha (qulflangan bo'lsa muddat tugaguncha) so'rov yuborilmaydi */
  block: null, retried: false,
  nextAt: 0, fails: 0,
  /** kanal → { v: yozilyaptimi, at } */
  rec: new Map(),
  /** RTSP parolni rad etgan oqimlar: kalit → vaqti */
  rtsp401: new Map(),
  ...extra,
});
/** Parol xato bo'lsa qayta urinilmaydi (hisob qulflanmasin). Qulflangan bo'lsa — muddati tugagach faqat bir marta. */
function block(s, e) {
  s.block = { code: e.code, until: e.code === "locked" && !s.retried ? e.until : null };
  s.error = scrub(e.message);
  s.nextAt = s.block.until ?? Infinity;
}
const RETRY = [15_000, 30_000, 60_000];
/** Saqlangan qurilmani tekshirish */
async function check(s) {
  if (s.block) { s.block = null; s.retried = true; }
  try {
    const d = await inspect(s.dev);
    Object.assign(s, { brand: d.brand, model: d.model, type: d.type, channels: d.channels, error: d.channels.length ? null : "Kanallar topilmadi", fails: 0, retried: false, nextAt: Date.now() + 60_000 });
  } catch (e) {
    for (const c of s.channels) c.online = false;
    if (e.auth) return block(s, e);
    s.error = scrub(e.message);
    s.nextAt = Date.now() + RETRY[Math.min(s.fails++, 2)];
  }
}
const brief = (v, n = 120) => String(v ?? "").slice(0, n);
let reported = "";
async function report(force) {
  if (!known) return;
  const body = JSON.stringify({
    version: VERSION, platform: `${os.type()} ${os.release()}`,
    publicKey: publicKey(),
    // Matnlar kesiladi, raqami yaroqsiz kanal tashlanadi: bitta buzuq qurilma butun hisobotni rad ettirmasin
    recorders: [...state.values()].map((s) => ({ id: s.dev.id, brand: s.brand, model: brief(s.model), host: s.dev.host || "", error: s.error && brief(s.error, 1000), channels: s.channels.length, type: s.type, serial: s.dev.serial && brief(s.dev.serial, 80) })),
    // Vaqtincha javob bermagan registrator kameralari ro'yxatdan tushmaydi — «aloqa yo'q» bo'lib turadi
    cameras: [...state.values()].flatMap((s) => s.channels.filter((c) => int(c.ch, 0, 9999)).map((c) => ({ ref: refOf(s.dev.id, c.ch), name: brief(c.name), online: c.online, info: c.info, recording: c.online === false ? null : s.rec.get(c.ch)?.v ?? null }))),
  });
  if (!force && body === reported) return;
  const r = await api("holat", { method: "POST", headers: { "Content-Type": "application/json" }, body });
  if (!r.ok) throw new Error(`ERP javobi: ${r.status}`);
  reported = body;
}
/** Hamma saqlangan registrator birinchi so'rovdayoq ro'yxatda bo'lsin: ERP yo'q registrator kameralarini o'chiradi */
let known = false;
function loadState() {
  for (const dev of loadDevices()) state.set(dev.id, newState(dev));
  known = true;
}
/** Aloqadagi qurilma daqiqada bir, uzilgani 15 → 30 → 60 soniyada tekshiriladi; o'zgarish darhol ERP'ga aytiladi */
async function checkLoop() {
  let full = 0, retryAt = 0;
  for (;;) {
    await pool([...state.values()].filter((s) => s.nextAt <= Date.now()), 4, check);
    if (Date.now() >= retryAt) {
      const force = Date.now() - full > 5 * 60_000;
      try { await report(force); if (force) full = Date.now(); } catch (e) { erp.ok = false; erp.error = e.message; retryAt = Date.now() + 15_000; }
    }
    await sleep(1000);
  }
}

/* ── ffmpeg ── */
/**
 * RTSP havola (ichida parol bor) buyruq satrida emas, ffmpeg'ning kirish oqimida beriladi — kompyuterdagi boshqa dasturlar jarayonlar
 * ro'yxatidan o'qiy olmaydi. Juda eski ffmpeg (5 dan past) buni bilmaydi — unda video ochilmaydi, yangilash so'raladi.
 */
let oldFfmpeg = false;
const OLD_FFMPEG = "Zavod kompyuteridagi ffmpeg eskirgan — 5 yoki undan yangi versiyasini o'rnating";
/** `low` — kechikish kam bo'lsin (jonli). Yozuvda ishlatilmaydi: ffmpeg boshidagi bir-ikki soniyani tashlab yuboradi. */
const rtspInput = (url, low = false) => ({ args: ["-f", "concat", "-safe", "0", "-protocol_whitelist", "pipe,rtsp,rtsps,rtp,srtp,udp,tcp,tls,crypto", "-i", "pipe:0"], input: `ffconcat version 1.0\nfile '${url.replace(/'/g, "%27").replace(/\s/g, "%20")}'\noption rtsp_transport tcp\noption timeout 10000000\n${low ? "option fflags nobuffer\n" : ""}` });
const DENIED = /\b401\b|Unauthorized/i;
const tail = (err) => scrub(err.trim()).slice(-400);

/* ── Surat ── */
function run(args, input, max = 3e6, ms = 15_000) {
  return new Promise((ok, fail) => {
    const p = spawn(ffmpeg, ["-hide_banner", "-loglevel", "error", ...args], { windowsHide: true });
    const out = []; let n = 0, err = "";
    const t = setTimeout(() => p.kill("SIGKILL"), ms);
    p.stdout.on("data", (c) => { n += c.length; if (n < max) out.push(c); });
    p.stderr.on("data", (c) => { err = (err + c).slice(-6000); });
    p.on("error", (e) => { clearTimeout(t); fail(e.code === "ENOENT" ? fault("ffmpeg topilmadi — o'rnatish faylini qayta ishga tushiring", "unsupported") : e); });
    p.on("close", (c) => { clearTimeout(t); if (c === 0 && n) ok(Buffer.concat(out)); else fail(DENIED.test(err) ? fault("Kamera RTSP parolni qabul qilmadi", "auth", { rtsp401: true }) : new Error(tail(err) || "Kameradan tasvir kelmadi")); });
    p.stdin.on("error", () => {});
    p.stdin.end(input);
  });
}
const SMALL = ["-frames:v", "1", "-vf", "scale='min(640,iw)':-2", "-q:v", "6", "-f", "image2pipe", "-c:v", "mjpeg", "pipe:1"];
const shrink = (jpeg) => run(["-f", "image2pipe", "-c:v", "mjpeg", "-i", "pipe:0", ...SMALL], jpeg);
/** JPEG kengligi (SOF bo'lagidan) */
function jpegWidth(b) {
  for (let o = 2; o + 9 < b.length && b[o] === 0xff;) {
    const m = b[o + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return b.readUInt16BE(o + 7);
    o += 2 + b.readUInt16BE(o + 2);
  }
  return 0;
}
const RTSP_PAUSE = 10 * 60_000;
/** RTSP parolni rad etgan oqimga 10 daqiqa qayta urinilmaydi (uchta oqim rad etilsa — butun qurilmaga): hisob qulflanmasin */
function rtspShut(s, key) {
  if (!s) return false;
  for (const [k, at] of s.rtsp401) if (Date.now() - at > RTSP_PAUSE) s.rtsp401.delete(k);
  return s.rtsp401.has(key) || s.rtsp401.size >= 3;
}
function rtspDenied(s, key) {
  s.rtsp401.set(key, Date.now());
  if (s.dev.kind === "rtsp") block(s, authError("Kamera parolni qabul qilmadi")); // boshqa tekshiruv yo'li yo'q
}
/** `wide` — preview: rasm albatta 640 px gacha kichraytiriladi */
async function snapshot({ s, dev, brand, ch }, ms = 15_000, wide = false) {
  if (brand.shotUri) {
    const r = await authed(dev, brand.shotUri(ch), { timeout: Math.min(ms, 10_000), max: 8e6 }).catch((e) => { if (e.auth) throw e; return null; });
    if (r?.status === 200 && r.body[0] === 0xff && r.body[1] === 0xd8) return r.body.length < 90_000 && !(wide && jpegWidth(r.body) > 640) ? r.body : shrink(r.body);
  }
  const key = `${ch}:false`;
  if (rtspShut(s, key)) throw new Error("RTSP parolni qabul qilmagan");
  if (oldFfmpeg) throw fault(OLD_FFMPEG, "unsupported");
  const src = rtspInput(brand.rtsp(dev, ch, false));
  try { return await run([...src.args, ...SMALL], src.input, 3e6, ms); } catch (e) { if (s && e.rtsp401) rtspDenied(s, key); throw e; }
}
const shooting = new Set(), shotAt = new Map();
let wantShots = [];
async function shotLoop() {
  for (;;) {
    const due = wantShots.filter((r) => !shooting.has(r) && Date.now() - (shotAt.get(r) ?? 0) > 9_000);
    for (const ref of due.slice(0, 4 - shooting.size)) {
      const cam = find(ref);
      shotAt.set(ref, Date.now());
      if (!cam || cam.s.channels.find((c) => c.ch === cam.ch)?.online === false) continue;
      shooting.add(ref);
      snapshot(cam)
        .then((b) => api(`surat?ref=${encodeURIComponent(ref)}`, { method: "PUT", headers: { "Content-Type": "image/jpeg" }, body: b }))
        .catch((e) => { shotAt.set(ref, Date.now() + 20_000); if (e.auth) block(cam.s, e); log("surat", ref, e.message); })
        .finally(() => shooting.delete(ref));
    }
    await sleep(500);
  }
}

/* ── Eski yozuv ── */
const clocks = new Map();
const DAY = 24 * 3_600_000;
/** Yozuv bo'laklari haqiqiy vaqtda, tutashlari birlashtirilgan: [{ from, to }] */
export async function recordings(cam, from, to) {
  if (!cam.brand.records) throw fault("Bu qurilma yozuvlarini ERP'dan ko'rib bo'lmaydi (faqat Hikvision va Dahua)", "unsupported");
  if (mem(cam.dev).archive === false) throw fault(mem(cam.dev).type === "camera" ? "Kamerada xotira kartasi yo'q — arxiv yozilmaydi" : "Registratorda disk topilmadi — arxiv yozilmaydi", "unsupported");
  const off = await clockOffset(cam), out = [];
  const list = (await cam.brand.records(cam.dev, cam.ch, from + off, to + off))
    .map(([a, b]) => ({ from: Math.max(from, Math.round(a - off)), to: Math.min(to, Math.round(b - off)) })).filter((x) => x.to > x.from).sort((a, b) => a.from - b.from);
  for (const x of list) { const p = out.at(-1); if (p && x.from - p.to <= 3000) p.to = Math.max(p.to, x.to); else out.push(x); }
  return out;
}
const REC_EVERY = 10 * 60_000;
/** Yozilyaptimi: oxirgi 15 daqiqada bo'lak bormi. Registrator band bo'lmasin — bittadan, kanal boshiga 10 daqiqada bir marta. */
async function recordLoop() {
  for (;;) {
    await sleep(1500);
    for (const s of [...state.values()]) {
      const c = !s.block && !s.error && BRANDS[s.dev.kind]?.records && s.channels.find((x) => x.online !== false && !(Date.now() - s.rec.get(x.ch)?.at < REC_EVERY));
      if (!c) continue;
      let v = null;
      if (mem(s.dev).archive === false) v = false;
      else try { v = (await recordings({ s, dev: s.dev, brand: BRANDS[s.dev.kind], ch: c.ch }, Date.now() - 15 * 60_000, Date.now())).length > 0; } catch (e) { if (e.auth) block(s, e); }
      s.rec.set(c.ch, { v, at: Date.now() });
    }
  }
}
/** Registrator soati bilan haqiqiy vaqt farqi (mintaqa va xato birga): yozuv registratorning O'Z soati bo'yicha qidiriladi */
async function clockOffset({ dev, brand }) {
  const c = clocks.get(dev.id);
  if (c && Date.now() - c.at < 10 * 60_000) return c.off;
  let m;
  try { m = String(await brand.clock(dev) ?? "").match(/^(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)/); } catch (e) { if (e.auth) throw e; }
  if (!m) { log("Registrator soati o'qilmadi, kompyuter mintaqasi olindi", dev.host); return -new Date().getTimezoneOffset() * 60_000; }
  const off = Date.parse(`${m[1]}T${m[2]}Z`) - Date.now();
  clocks.set(dev.id, { off, at: Date.now() });
  return off;
}

/* ── Jonli video ── */
/** sid → { stop } */
const live = new Map();
/** H.265 beradigan oqimlar (birinchi ochilganda aniqlanadi) */
const hevc = new Set();
/**
 * Yozuv to'liq keldimi. Aloqa uzilsa ham ffmpeg xatosiz tugaydi, shuning uchun kelgan video uzunligi so'ralganiga (kam bo'lsa — registrator
 * ro'yxatidagi yozuv uzunligiga) solishtiriladi. «Yozuv tugadi» — ERP faylni to'liq deb biladigan yagona belgi.
 */
async function whole(cam, from, to, seconds) {
  const enough = (ms) => seconds + Math.min(5, ms / 4000) >= ms / 1000;
  if (enough(to - from)) return true;
  try { const list = await recordings(cam, from, to); return list.length > 0 && enough(list.reduce((n, x) => n + x.to - x.from, 0)); } catch { return false; }
}
/** O'zi tugagan oqimlar: ERP ro'yxatni yangilaguncha qayta ochilmasin */
const ended = new Set();
const MAX_H264 = 3;
/**
 * `from`/`to` (ms) berilsa — jonli emas, registratordagi yozuv. `speed` — yozuv shuncha marta tez uzatiladi (vaqt belgilari o'zgarmaydi),
 * `full` — yuklab olish: imkon qadar tez, bo'lak tashlanmaydi. `audio` — ovoz AAC'ga o'giriladi (kamerada bo'lsa).
 */
function startStream({ sid, ref, main, h264, from, to, audio, speed, full }) {
  const send = (q, body, headers = {}) => api(`oqim?sid=${sid}&${q}`, { method: "POST", headers: { "Content-Type": "application/octet-stream", ...headers }, body });
  const say = (m) => {
    ended.add(sid); setTimeout(() => ended.delete(sid), 60_000).unref();
    void send("xato=" + encodeURIComponent(m)).catch(() => {});
  };
  let cam;
  try { cam = need(ref); } catch (e) { return say(e.message); }
  if (oldFfmpeg) return say(OLD_FFMPEG);
  if (from && !cam.brand.playback) return say("Bu registrator yozuvini ERP'dan ochib bo'lmaydi (faqat Hikvision va Dahua)");
  const memo = `${ref}:${from ? "yozuv" : main}`, key = `${cam.ch}:${from ? "yozuv" : !!main}`;
  if (rtspShut(cam.s, key)) return say("Kamera video (RTSP) uchun parolni qabul qilmadi — hisob huquqini tekshiring, 10 daqiqadan keyin qayta uriniladi");
  if (h264 && [...live.values()].filter((x) => x.h264).length >= MAX_H264) return say(`Bir vaqtda ${MAX_H264} tagacha kamera H.264 ga o'giriladi — boshqasini yoping yoki kamera sozlamasida kodekni H.264 qiling`);
  const video = h264
    ? ["-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency", "-pix_fmt", "yuv420p", "-vf", "scale='min(1280,iw)':-2", "-g", "50", "-b:v", "900k", "-maxrate", "1200k", "-bufsize", "2400k"]
    : ["-c:v", "copy"];
  const sound = audio ? ["-map", "0:a:0?", "-c:a", "aac", "-b:a", "32k", "-ar", "16000", "-ac", "1", "-max_interleave_delta", "1000000"] : ["-an"];
  const pace = !from || full ? [] : [0.5, 2, 4].includes(speed) ? ["-readrate", String(speed)] : ["-re"];
  // H.265 brauzerda (ayniqsa Safari) faqat `hvc1` belgisi bilan ochiladi; H.264 ga bu belgi berilsa ffmpeg xato qaytaradi
  const args = (src, tagged) => ["-hide_banner", "-loglevel", "error", "-fflags", from ? "+genpts" : "+genpts+nobuffer", ...pace, ...src.args, "-map", "0:v:0", ...sound,
    ...video, ...(tagged ? ["-tag:v", "hvc1"] : []), ...(from ? ["-t", String((to - from) / 1000)] : []), "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-frag_duration", "500000", "-f", "mp4", "pipe:1"];
  let stopped = false, proc, source = "", alt = 0;
  const stop = () => { if (stopped) return; stopped = true; live.delete(sid); proc?.kill("SIGKILL"); };
  const fail = (m) => { if (stopped) return; stop(); say(m); };
  live.set(sid, { stop, h264: !!h264, id: cam.dev.id });
  const begin = (tagged) => {
    const cut = new Fragmenter(), queue = [];
    let skip = false, retag = false, err = "", sending = false, got = false, seq = 0, finish = null, scale = 0, seconds = 0;
    const src = rtspInput(from ? source : cam.brand.rtsp(cam.dev, cam.ch, main, alt || undefined), !from);
    const child = proc = spawn(ffmpeg, args(src, tagged), { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    child.stdin.on("error", () => {});
    child.stdin.end(src.input);
    const pump = async () => {
      if (sending) return;
      sending = true;
      try {
        while (queue.length && !stopped) {
          const f = queue.shift();
          const r = await send(`n=${seq++}&tur=${f.init ? "bosh" : f.key ? "kalit" : "davom"}`, f.data, f.codec ? { "X-Codec": f.codec } : {});
          if (r.status !== 204) return stop(); // ko'ruvchi qolmagan
          if (from && queue.length < 6) child.stdout.resume();
        }
      } catch (e) { log("oqim", ref, e.message); stop(); } finally { sending = false; }
      finish?.();
    };
    child.stdout.on("data", (c) => {
      if (stopped || retag) return;
      try {
        for (const f of cut.push(c)) {
          if (f.codec?.startsWith("hvc1") && !tagged) { hevc.add(memo); retag = true; child.kill("SIGKILL"); return; }
          if (!got && alt) (mem(cam.dev).alt ??= new Map()).set(cam.ch, alt);
          got = true;
          if (f.init) scale = timescale(f.data); else if (from && scale) seconds += videoSeconds(f.data, scale);
          // Internet sekin: navbat to'lsa, keyingi kalit kadrgacha tashlanadi — video orqada qolib ketmaydi
          // (yozuvda kadr tashlanmaydi — registratordan o'qish sekinlashadi)
          if (!from && queue.length > 12 && !f.init) { while (queue.length && !queue.at(-1).init) queue.pop(); skip = true; }
          if (skip && !f.init) { if (!f.key) continue; skip = false; }
          queue.push(f);
        }
        if (from && queue.length > 12) child.stdout.pause();
        void pump();
      } catch (e) { err = e.message; child.kill("SIGKILL"); }
    });
    child.stderr.on("data", (c) => { err = (err + c).slice(-6000); });
    child.on("error", (e) => { err = e.code === "ENOENT" ? "ffmpeg topilmadi" : e.message; });
    child.on("close", (code) => {
      if (stopped) return;
      if (retag) return begin(true);
      if (tagged && !got) hevc.delete(memo); // registratorda kodek almashgan bo'lishi mumkin — keyingi safar belgisiz
      if (code !== 0 || err) log("oqim to'xtadi", ref, tail(err));
      if (DENIED.test(err)) { rtspDenied(cam.s, key); return fail("Registrator parolni qabul qilmadi"); }
      if (!got && err === "ffmpeg topilmadi") return fail("Zavod kompyuterida ffmpeg topilmadi — o'rnatish faylini qayta ishga tushiring");
      // Eski dasturli qurilmada oqim yo'li boshqacha bo'lishi mumkin
      if (!got && !from && /\b(400|404|454)\b|Not Found/i.test(err) && cam.s.channels.find((c) => c.ch === cam.ch)?.online !== false && alt < (cam.brand.alts?.(cam.dev) ?? 0)) { alt++; return begin(tagged); }
      if (!from) return fail(got ? "Kamera aloqasi uzildi" : "Kameradan video kelmadi");
      if (!got) return fail("Bu vaqtda yozuv topilmadi");
      const clean = code === 0 && !/Connection|timed out|I\/O error|Error during demuxing|Input\/output/i.test(err);
      finish = () => {
        if (queue.length || sending) return;
        finish = null;
        void (async () => fail(clean && await whole(cam, from, to, seconds) ? "Yozuv tugadi" : "Yozuv o'rtasida uzilib qoldi"))();
      };
      void pump();
    });
  };
  const open = () => { try { begin(!h264 && hevc.has(memo)); } catch (e) { log("oqim", ref, e.message); fail("Kameradan video kelmadi"); } };
  if (!from) return open();
  clockOffset(cam).then((off) => {
    if (stopped) return;
    source = cam.brand.playback(cam.dev, cam.ch, from + off, to + off);
    open();
  }).catch((e) => {
    if (e.auth) block(cam.s, e);
    fail(e.auth ? "Registrator parolni qabul qilmadi" : "Registrator javob bermadi");
  });
}

/* ── Kamerani burish (PTZ) ── */
const PTZ_HOLD = 1500;
/** ref → { timer, seq, chain } */
const moving = new Map();
/** Oxirgi buyruqdan 1,5 s keyin o'zi to'xtaydi: brauzer yopilsa yoki internet uzilsa kamera aylanib ketmaydi */
async function move(ref, pan, tilt, zoom) {
  const cam = need(ref);
  if (!cam.brand.ptz) throw fault("Bu qurilmada kamerani ERP'dan burib bo'lmaydi (faqat Hikvision)", "unsupported");
  const m = moving.get(ref) ?? { timer: null, seq: 0, chain: Promise.resolve() };
  moving.set(ref, m);
  const n = ++m.seq, still = !pan && !tilt && !zoom;
  clearTimeout(m.timer);
  const halt = async () => {
    for (let i = 0; i < 3; i++) try { return await cam.brand.ptz(cam.dev, cam.ch, 0, 0, 0); } catch (e) { if (e.auth || i === 2) throw e; await sleep(200); }
  };
  if (!still) m.timer = setTimeout(() => {
    m.seq++;
    m.chain = m.chain.then(halt).catch((e) => log("ptz to'xtamadi", ref, e.message)).then(() => { if (m.seq === n + 1) moving.delete(ref); });
  }, PTZ_HOLD);
  // Buyruqlar tartib bilan ketadi; navbatda yangisi bo'lsa eskisi tashlanadi
  const job = m.chain.then(() => (still ? halt() : n === m.seq ? cam.brand.ptz(cam.dev, cam.ch, pan, tilt, zoom) : undefined));
  m.chain = job.catch(() => {});
  try { await job; } catch (e) {
    if (e.auth) block(cam.s, e);
    if (e.code === "unsupported" && m.seq === n) { clearTimeout(m.timer); moving.delete(ref); } // kamera qimirlamagan — to'xtatish shart emas
    throw e;
  } finally { if (still && m.seq === n) moving.delete(ref); }
  return true;
}

/* ── Qurilma qo'shish: ERP ustasi va lokal sahifa bitta yo'ldan o'tadi ── */

const MAX_DEVICES = 50, TOKEN_MS = 10 * 60_000;
/** token → tekshirilgan qurilma (paroli bilan) — bir martalik, faqat xotirada */
const tokens = new Map();
/** Manzil → xato parol vaqtlari: 10 daqiqada 3 tadan ko'p urinilmaydi */
const wrong = new Map(), examining = new Set();
const sameSpot = (a, b) => a.kind !== "rtsp" && b.kind !== "rtsp" && a.host === b.host && a.port === b.port;
const sameSerial = (a, b) => !!a.serial && a.serial.length >= 8 && a.serial === b.serial && a.kind === b.kind && (a.kind === "hikvision" || a.kind === "dahua");
const sameDevice = (a, b) => (a.kind === "rtsp" ? b.kind === "rtsp" && a.url === b.url : sameSpot(a, b) || sameSerial(a, b));

/** Yangi kiritilgan qurilmani o'qish. Qaytadi: `inspect` natijasi va shu kamera allaqachon bor bo'lsa — qayerda. */
async function examine(d) {
  const recent = (wrong.get(d.host) ?? []).filter((t) => Date.now() - t < TOKEN_MS);
  if (recent.length) wrong.set(d.host, recent); else wrong.delete(d.host);
  if (recent.length >= 3) throw fault(`Bu qurilmaga 3 marta noto'g'ri parol kiritildi. Hisob qulflanmasligi uchun ${Math.ceil((recent[0] + TOKEN_MS - Date.now()) / 60_000)} daqiqadan keyin urinib ko'ring`, "locked");
  if (examining.has(d.host)) throw fault("Bu qurilma hozir tekshirilmoqda — biroz kuting", "unsupported");
  examining.add(d.host);
  hideDevice(d);
  try {
    const old = loadDevices().find((x) => sameSpot(x, d));
    if (old?.kind === "onvif") d.media = old.media ?? 1; // kanallar tartibi almashmasin
    const r = await inspect(d);
    if (!r.channels.length) throw fault(d.only ? `${d.only[0]}-kanal qurilmada topilmadi` : "Kanallar topilmadi", "unsupported");
    let duplicate;
    for (const s of state.values()) {
      const c = s.channels.find((x) => (d.kind !== "rtsp" || d.host !== "127.0.0.1") && x.source && x.source === d.host || (x.sourceSerial && x.sourceSerial === d.serial));
      if (sameDevice(d, s.dev)) { duplicate = nameOf(s); break; }
      if (c) duplicate = `${nameOf(s)} — ${c.name}`;
    }
    return { ...r, duplicate };
  } catch (e) {
    if (e.auth && e.code !== "locked") wrong.set(d.host, [...recent, Date.now()]);
    throw e;
  } finally { examining.delete(d.host); }
}

/** Tasdiqlangan qurilmani saqlash. Shu qurilma avval ulangan bo'lsa — o'rniga (parol yangilanadi, kameralar nomi va tartibi saqlanadi). */
async function addDevice(d, r, picks, name) {
  const list = loadDevices(), old = list.find((x) => sameDevice(d, x)), prev = old && state.get(old.id);
  const all = r.channels.map((c) => c.ch);
  const chosen = [...new Set(picks ?? all)];
  if (!chosen.length || chosen.some((c) => !all.includes(c))) throw fault("Kamera tanlanmagan", "unsupported");
  if (old && !prev?.error && ["host", "port", "user", "pass", "url"].every((k) => old[k] === d[k]) && !!old.https === !!d.https && (old.rtspSet ?? 0) === (d.rtspSet ?? 0)
    && (!old.only || chosen.every((c) => old.only.includes(c)))) throw fault(`Bu qurilma allaqachon ulangan: ${prev ? nameOf(prev) : old.name || old.host}`, "duplicate");
  if (!old && list.length >= MAX_DEVICES) throw fault(`Bitta dasturga ${MAX_DEVICES} tagacha qurilma ulash mumkin`, "unsupported");
  if (old) d.id = old.id;
  const label = String(name ?? "").trim().slice(0, 80) || old?.name;
  if (label) d.name = label;
  // Hammasi tanlansa cheklov yo'q (keyin qo'shilgan kamera o'zi ko'rinadi); qayta qo'shishda oldingi kameralar yo'qolmaydi
  const every = !d.only && chosen.length === all.length;
  if (every || (old && !old.only)) delete d.only; else d.only = [...new Set([...(old?.only ?? []), ...chosen])].sort((a, b) => a - b);
  saveDevices([...list.filter((x) => x.id !== d.id), persist(d)]);
  if (old) stopDevice(d.id);
  const channels = d.only || every ? r.channels.filter((c) => !d.only || d.only.includes(c.ch)) : r.channels;
  // Oldingi kameralar hozirgi tekshiruvda ko'rinmagan bo'lsa (bitta kanal so'ralgan) — ro'yxatdan tushmasin, tekshiruv yangilaydi
  for (const c of prev?.channels ?? []) if (!channels.some((x) => x.ch === c.ch)) channels.push(c);
  state.set(d.id, newState(d, { brand: r.brand, model: r.model, type: r.type, error: null, channels, nextAt: prev ? 0 : Date.now() + 60_000 }));
  known = true;
  await report(true).catch(() => {});
  return { id: d.id, count: chosen.length, updated: !!old };
}
function stopDevice(id) {
  for (const s of [...live.values()]) if (s.id === id) s.stop();
  clocks.delete(id);
}
async function removeDevice(id) {
  saveDevices(loadDevices().filter((d) => d.id !== id));
  state.delete(id);
  stopDevice(id);
  await report(true).catch(() => {});
  return true;
}

const PREVIEW_MS = 20_000, PREVIEW_MAX = 4e6;
/** Kanallar surati: 4 tadan, jami 20 soniya. Surat kelmasa — kanal suratsiz ko'rsatiladi. */
async function previews(d, channels) {
  const until = Date.now() + PREVIEW_MS, brand = BRANDS[d.kind], shots = new Map();
  let total = 0, denied = null, timer;
  await Promise.race([
    pool(channels.filter((c) => c.online !== false), 4, async ({ ch }) => {
      const left = until - Date.now();
      if (denied || left < 500 || total > PREVIEW_MAX) return;
      try { const b = (await snapshot({ dev: d, brand, ch }, left, true)).toString("base64"); total += b.length; if (total <= PREVIEW_MAX) shots.set(ch, b); } catch (e) { if (e.code === "auth" || e.auth) denied = e; }
    }),
    new Promise((ok) => { timer = setTimeout(ok, PREVIEW_MS); }),
  ]);
  clearTimeout(timer);
  return { shots, denied };
}

const int = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;
/** ERP'dan keladigan vazifalar (SHU yerda bajariladi, natija `natija` ga yuboriladi) */
const tasks = {
  async qidir() {
    const have = new Set([...state.values()].map((s) => s.dev.host));
    return (await discover()).map((x) => ({ ...x, added: have.has(x.host) }));
  },
  async tekshir(data) {
    if (!isLan(data.host)) throw fault("Faqat zavod ichki tarmog'idagi IP manzil kiritiladi (masalan 192.168.1.64)", "unsupported");
    const x = openSecret(data);
    hide(x.pass);
    const d = data.kind === "rtsp" ? deviceFrom({ url: x.url || "yoq", user: x.user, pass: x.pass }) : deviceFrom({ ...data, user: x.user, pass: x.pass });
    if (d.error) throw fault(d.error, "unsupported");
    if (d.host !== data.host) throw fault("RTSP havoladagi manzil kiritilgan IP bilan bir xil bo'lishi kerak", "unsupported");
    const r = await examine(d), { shots, denied } = await previews(d, r.channels);
    if (d.kind === "rtsp" && !shots.size) { // havolani boshqa yo'l bilan tekshirib bo'lmaydi
      if (denied) wrong.set(d.host, [...(wrong.get(d.host) ?? []), Date.now()]);
      throw denied ?? fault("Havoladan tasvir kelmadi — manzil, port va yo'lni tekshiring", "offline");
    }
    const token = randomBytes(24).toString("base64url");
    tokens.set(token, { d, r });
    setTimeout(() => tokens.delete(token), TOKEN_MS).unref();
    return {
      token, brand: r.brand, model: r.model, serial: r.serial, firmware: r.firmware, type: r.type, duplicate: r.duplicate,
      channels: r.channels.map((c) => ({ ch: c.ch, name: c.name, online: c.online, main: c.info.main, sub: c.info.sub, ptz: c.info.ptz, audio: c.info.audio, shot: shots.get(c.ch) })),
    };
  },
  async qosh({ token, name, channels }) {
    const t = tokens.get(token);
    if (!t) throw fault("Tekshiruv muddati o'tdi — qurilmani qayta tekshiring", "expired");
    if (!Array.isArray(channels)) throw fault("Kamera tanlanmagan", "unsupported");
    tokens.delete(token);
    const { id, count } = await addDevice(t.d, t.r, channels.map((c) => c?.ch), name);
    return { id, count };
  },
  ochir: ({ id }) => removeDevice(String(id)),
  async ptz({ ref, pan = 0, tilt = 0, zoom = 0 }) {
    if (![pan, tilt, zoom].every((v) => Number.isFinite(v) && Math.abs(v) <= 100)) throw fault("PTZ qiymati noto'g'ri", "unsupported");
    return move(String(ref), Math.round(pan), Math.round(tilt), Math.round(zoom));
  },
  async yozuvlar({ ref, from, to }) {
    if (!int(from, 1, 1e14) || !int(to, 1, 1e14) || from >= to || to - from > DAY) throw fault("Vaqt oralig'i noto'g'ri (ko'pi bilan 24 soat)", "unsupported");
    const cam = need(ref);
    try { return await recordings(cam, from, to); } catch (e) { if (e.auth) block(cam.s, e); throw e; }
  },
};
const CODES = new Set(["auth", "locked", "offline", "unsupported", "duplicate", "expired"]);
export async function runTask({ type, data }) {
  try {
    if (!Object.hasOwn(tasks, type)) throw fault("Dastur bu vazifani bilmaydi — yangilanishini kuting", "unsupported");
    return { ok: await tasks[type](data ?? {}) };
  } catch (e) {
    if (!e.known) log("vazifa", type, e.message);
    return { error: e.known ? scrub(e.message) : "Dasturda kutilmagan xato — zavod kompyuteridagi jurnalni tekshiring", code: CODES.has(e.code) ? e.code : undefined };
  }
}
/** id → { at, body, sent }: vazifa takror kelsa qayta bajarilmaydi, yetib bormagan natija qayta yuboriladi */
const jobs = new Map(), waiting = [];
let running = 0;
function takeTasks(list) {
  for (const [id, j] of jobs) if (Date.now() - j.at > 15 * 60_000) jobs.delete(id);
  for (const t of Array.isArray(list) ? list : []) {
    const j = jobs.get(t.id);
    if (j) { if (j.body && !j.sent && !j.sending) void deliver(t.id, j); continue; }
    jobs.set(t.id, { at: Date.now(), body: null, sent: false, sending: false });
    waiting.push({ ...t, at: Date.now() });
  }
  nextTask();
}
function nextTask() {
  while (running < 4 && waiting.length) {
    const i = waiting.findIndex((t) => t.type === "ptz"), [t] = waiting.splice(Math.max(i, 0), 1); // burish kutib qolmasin
    if (Date.now() - t.at > (t.type === "ptz" ? 5_000 : 60_000)) { jobs.delete(t.id); continue; } // ERP javobni kutmay qo'ygan
    running++;
    void runTask(t).then((r) => { const j = jobs.get(t.id); if (j) { j.body = JSON.stringify(r); return deliver(t.id, j); } }).finally(() => { running--; nextTask(); });
  }
}
async function deliver(id, j) {
  j.sending = true;
  for (let i = 0; i < 3 && !j.sent; i++) {
    if (i) await sleep(1000 * i);
    try { const r = await api(`natija?id=${encodeURIComponent(id)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: j.body }); j.sent = r.status < 500; } catch (e) { log("natija", e.message); }
  }
  j.sending = false;
  if (j.sent) j.body = null;
}

async function commandLoop() {
  let v = "", wait = 1000;
  for (;;) {
    try {
      const r = await api(`buyruq?v=${v}`, { timeout: 40_000 });
      if (!r.ok) throw new Error(`ERP javobi: ${r.status}`);
      const d = await r.json();
      v = d.v; wantShots = d.shots;
      process.send?.("ok"); // nazoratchi: yangi nusxa ERP bilan ishlay oldi
      if (d.report) await report(true);
      const want = new Set(d.streams.map((s) => s.sid));
      for (const [sid, s] of live) if (!want.has(sid)) s.stop();
      for (const s of d.streams) if (!live.has(s.sid) && !ended.has(s.sid)) startStream(s);
      takeTasks(d.tasks);
      Object.assign(erp, { ok: true, error: null, at: Date.now() });
      wait = 1000;
      if (d.build && d.build !== BUILD) void selfUpdate(d.build);
    } catch (e) {
      Object.assign(erp, { ok: false, error: e.name === "TimeoutError" || e.message === "fetch failed" ? "ERP bilan aloqa yo'q — internetni tekshiring" : e.message });
      wantShots = [];
      for (const s of [...live.values()]) s.stop();
      await sleep(wait); wait = Math.min(wait * 2, 30_000); v = "";
    }
  }
}

/* ───────────── O'zini yangilash ───────────── */

const SELF = fileURLToPath(import.meta.url);
const OLD = SELF.replace(/\.mjs$/, ".eski.mjs");
const RESTART = 75; // ishchi «yangi nusxa qo'yildi, qayta ko'tar» deb chiqadi
const sha = (b) => createHash("sha256").update(b).digest("hex");
const BUILD = sha(fs.readFileSync(SELF));
const readJson = (n) => { try { return JSON.parse(fs.readFileSync(file(n), "utf8")); } catch { return null; } };
let updating = false, updateSince = 0, updateRetry = 0;
/** ERP'dagi nusxa boshqa bo'lsa: yuklaydi, belgisi va sintaksisini tekshiradi, almashtiradi. Kimdir video ko'rayotgan bo'lsa kutadi. */
async function selfUpdate(build) {
  // Faqat nazoratchi ostida va o'z papkasidan ishlayotganda: qo'lda (masalan manba papkasidan) ochilgan fayl almashtirilmasin
  if (updating || !process.send || Date.now() < updateRetry || fs.realpathSync(DIR) !== path.dirname(fs.realpathSync(SELF))) return;
  updateSince ||= Date.now();
  if ((live.size || running || tokens.size) && Date.now() - updateSince < 6 * 3_600_000) return;
  const bad = readJson("yaroqsiz.json");
  if (bad?.build === build && Date.now() - bad.at < 24 * 3_600_000) return;
  updating = true;
  const tmp = SELF.replace(/\.mjs$/, ".yangi.mjs");
  try {
    const r = await api("dastur", { timeout: 60_000 });
    if (!r.ok) throw new Error(`ERP javobi: ${r.status}`);
    const b = Buffer.from(await r.arrayBuffer());
    if (sha(b) !== build) throw new Error("yuklangan fayl belgisi mos kelmadi");
    fs.writeFileSync(tmp, b);
    const c = spawnSync(process.execPath, ["--check", tmp], { windowsHide: true, timeout: 20_000 });
    if (c.status !== 0) throw new Error("yangi nusxa ochilmadi");
    fs.copyFileSync(SELF, OLD);
    fs.writeFileSync(file("sinov.json"), JSON.stringify({ build }));
    fs.renameSync(tmp, SELF);
    log("Dastur yangilandi, qayta ishga tushmoqda");
    for (const s of [...live.values()]) s.stop();
    process.exit(RESTART);
  } catch (e) {
    log("yangilash", e.message);
    fs.rmSync(tmp, { force: true });
    updating = false; updateRetry = Date.now() + 10 * 60_000;
  }
}

/**
 * Nazoratchi: ishchi jarayonni ko'taradi va yiqilsa qayta ishga tushiradi. Yangilanishdan keyin ishchi 3 daqiqada ERP bilan
 * bog'lana olmasa yoki yiqilsa — oldingi nusxa qaytariladi (zavodga borib qo'lda tuzatish shart bo'lmasin).
 */
const TRIAL_MS = Number(process.env.INSOF_KAMERA_SINOV_MS) || 3 * 60_000;
function supervise() {
  let child, closing = false, pause = 1000;
  const start = () => {
    const trial = readJson("sinov.json"), born = Date.now();
    let ok = false;
    child = fork(SELF, ["--ish"], { windowsHide: true });
    const timer = trial && setTimeout(() => child.kill("SIGKILL"), TRIAL_MS);
    child.on("message", (m) => {
      if (m !== "ok" || ok) return;
      ok = true;
      clearTimeout(timer);
      if (trial) fs.rmSync(file("sinov.json"), { force: true });
    });
    child.on("error", (e) => log("nazoratchi", e.message));
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (closing) return;
      if (trial && !ok) {
        try {
          fs.writeFileSync(file("yaroqsiz.json"), JSON.stringify({ build: trial.build, at: Date.now() }));
          fs.copyFileSync(OLD, SELF);
          log("Yangi nusxa ishlamadi — oldingisi qaytarildi");
        } catch (e) { log("nazoratchi", e.message); }
        fs.rmSync(file("sinov.json"), { force: true });
      }
      pause = code === RESTART || Date.now() - born > 60_000 ? 1000 : Math.min(pause * 2, 60_000);
      setTimeout(start, pause);
    });
  };
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { closing = true; child?.kill(sig); setTimeout(() => process.exit(0), 500); });
  start();
}

/* ───────────── Sozlash sahifasi (faqat shu kompyuterdan) ───────────── */

const PAGE = `<!doctype html><html lang="uz"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Insof Kamera</title>
<style>body{font:15px/1.5 system-ui,Segoe UI,sans-serif;margin:0;background:#f5f6f8;color:#0f172a}main{max-width:760px;margin:32px auto;padding:0 16px}
section{background:#fff;border:1px solid #e2e8f0;border-radius:14px;padding:20px;margin:16px 0}h1{font-size:22px;margin:0}h2{font-size:16px;margin:0 0 12px}
label{display:block;font-size:13px;color:#475569;margin:10px 0 4px}input{width:100%;box-sizing:border-box;height:40px;border:1px solid #cbd5e1;border-radius:10px;padding:0 12px;font:inherit}
button{height:40px;border:0;border-radius:10px;padding:0 16px;font:600 14px system-ui;background:#0f172a;color:#fff;cursor:pointer}button.g{background:#e2e8f0;color:#0f172a}button:disabled{opacity:.5}
.row{display:flex;gap:12px;align-items:center;justify-content:space-between;padding:10px 0;border-top:1px solid #f1f5f9}.two{display:grid;grid-template-columns:2fr 1fr;gap:12px}.three{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}select{width:100%;height:40px;border:1px solid #cbd5e1;border-radius:10px;padding:0 8px;font:inherit;background:#fff}.c{display:flex;gap:8px;align-items:center;margin-top:10px}.c input{width:auto;height:auto}
.ok{color:#047857}.bad{color:#b91c1c}.m{color:#64748b;font-size:13px}details{margin-top:12px}</style>
<main><h1>Insof Kamera</h1><p id="erp" class="m">Tekshirilmoqda…</p><p id="key" class="m"></p>
<section><h2>Ulangan qurilmalar</h2><div id="list" class="m">—</div></section>
<section><h2>Qurilma qo'shish</h2><button id="find">Tarmoqdan qidirish</button> <span id="fm" class="m"></span><div id="found"></div>
<form id="add"><div class="two"><div><label>IP manzil</label><input name="host" required placeholder="192.168.1.64"></div><div><label>Port</label><input name="port" value="80" inputmode="numeric"></div></div>
<div class="three"><div><label>Qurilma turi</label><select name="kind"><option value="auto">Avto</option><option value="hikvision">Hikvision</option><option value="dahua">Dahua</option><option value="onvif">ONVIF</option></select></div>
<div><label>RTSP port</label><input name="rtspPort" inputmode="numeric" placeholder="554"></div><div><label>Kanal raqami</label><input name="channel" inputmode="numeric" placeholder="hammasi"></div></div>
<label class="c"><input type="checkbox" name="https"> HTTPS orqali ulanish</label>
<label>Login</label><input name="user" value="admin" autocomplete="off"><label>Parol</label><input name="pass" type="password" autocomplete="new-password">
<p class="m">Parol faqat shu kompyuterda shifrlangan holda saqlanadi, ERP'ga yuborilmaydi.</p><button>Ulash</button> <span id="am"></span></form>
<details><summary>go2rtc orqali ulash</summary>
<p class="m">Shu kompyuterda ishlayotgan go2rtc oqimlarini tanlang. Ulashdan oldin bir kadr tekshiriladi. Faqat jonli tasvir va suratlar.</p>
<p id="relay" class="m"></p><button class="g" id="streams">Oqimlarni olish</button><p id="streamMsg" class="m"></p><div id="streamList"></div></details>
<details><summary class="m">Alohida RTSP havola bilan qo'shish</summary><form id="rt"><label>Nomi</label><input name="name" required><label>RTSP havola</label><input name="url" required placeholder="rtsp://login:parol@192.168.1.70:554/..."><p><button class="g">Qo'shish</button> <span id="rm"></span></p></form></details></section></main>
<script>
const $=(i)=>document.getElementById(i),api=async(p,b)=>{const r=await fetch(p,{method:b?"POST":"GET",headers:{"X-Insof":"1","Content-Type":"application/json"},body:b?JSON.stringify(b):undefined});return r.json()};
const el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e};
async function load(){const d=await api("/holat");$("erp").textContent=d.erp.ok?"ERP bilan ulangan: "+d.url:d.erp.error;$("erp").className=d.erp.ok?"ok":"bad";$("key").textContent="Kalit izi: "+d.keyPrint+" · versiya "+d.version;
const g=d.go2rtc;$("relay").textContent="Holati: "+(g.running?"ishlayapti":g.installed?"ishlamayapti":"o'rnatilmagan")+(g.error?" — "+g.error:"");
const l=$("list");l.replaceChildren();if(!d.devices.length)l.textContent="Hali qurilma qo'shilmagan";
for(const x of d.devices){const r=el("div","row"),a=el("div");a.append(el("b","",x.name),el("div","m",(x.host&&x.host!==x.name?x.host+" · ":"")+x.brand+(x.model?" · "+x.model:"")+" · "+x.channels+" ta kamera"));if(x.error)a.append(el("div","bad",x.error));
const b=el("button","g","O'chirish");b.onclick=async()=>{if(confirm("Qurilma o'chirilsinmi?")){await api("/ochir",{id:x.id});load()}};r.append(a,b);l.append(r)}}
$("find").onclick=async()=>{$("find").disabled=true;$("fm").textContent="Qidirilmoqda, 10–20 soniya…";const d=await api("/qidir",{});$("find").disabled=false;if(d.error){$("fm").textContent=d.error;return}$("fm").textContent=d.length?d.length+" ta qurilma topildi":"Topilmadi — IP manzilni qo'lda kiriting";
$("found").replaceChildren(...d.map(x=>{const r=el("div","row"),a=el("div");a.append(el("b","",x.host),el("div","m",[{hikvision:"Hikvision",dahua:"Dahua",onvif:"ONVIF"}[x.kind],x.model,x.added&&"ulangan"].filter(Boolean).join(" · ")||"kamera yoki registrator"));const b=el("button","g","Tanlash");b.onclick=()=>{const f=$("add");f.host.value=x.host;f.port.value=x.port;f.kind.value="auto";f.pass.focus()};r.append(a,b);return r}))};
$("streams").onclick=async()=>{
  const msg=$("streamMsg"),list=$("streamList");
  list.replaceChildren();msg.textContent="Tekshirilmoqda…";$("streams").disabled=true;
  try {
    const data=await api("/go2rtc",{});
    msg.textContent=data.error||(data.skipped?data.skipped+" ta nom mos kelmadi. Lotin harflari, raqam, nuqta, - va _ ishlating.":data.streams.length?"":"go2rtc da oqimlar topilmadi");
    for(const stream of data.streams||[]){
      const row=el("div","row"),info=el("div","",stream.name),status=el("div","bad");
      const btn=el("button","g",stream.connected?"Ulangan":"Tekshirish va ulash");
      btn.disabled=stream.connected;
      btn.onclick=async()=>{
        btn.disabled=true;status.textContent="";btn.textContent="Tekshirilmoqda…";
        try {
          const result=await api("/qosh",{stream:stream.name});
          if(result.error){status.textContent=result.error;btn.disabled=false}
          else load();
        }catch{status.textContent="Dasturga ulanib bo'lmadi";btn.disabled=false}
        btn.textContent=btn.disabled?"Ulangan":"Qayta urinish";
      };
      info.append(status);row.append(info,btn);list.append(row);
    }
  }catch{msg.textContent="Dasturga ulanib bo'lmadi"}
  finally{$("streams").disabled=false}
};
let force="";const send=(f,m,p)=>f.onsubmit=async(e)=>{e.preventDefault();const b=f.querySelector("button");b.disabled=true;m.className="m";m.textContent="Ulanmoqda…";let d;try{d=await api(p,{...Object.fromEntries(new FormData(f)),force})}catch{d={error:"Dasturga ulanib bo'lmadi"}}force=d.force||"";b.disabled=false;m.className=d.error?"bad":"ok";m.textContent=d.error||d.note;if(!d.error){f.reset();load()}};
send($("add"),$("am"),"/qosh");send($("rt"),$("rm"),"/qosh");load();setInterval(load,5000);
</script></html>`;

// go2rtc manba URL va parollarini brauzerga uzatmaymiz. Faqat lokal, nomlangan RTSP oqimlari.
const streamName = (name) => typeof name === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,79}$/.test(name);
const relayUrl = (name) => `rtsp://127.0.0.1:8554/${name}`;
export async function relayStreams(devices, get = request) {
  const failed = (why) => ({ error: `${why}. Hikvision va Dahua uchun go2rtc kerak emas` });
  let r;
  try { r = await get("http://127.0.0.1:1984/api/streams", { timeout: 4000, max: 2e6 }); } catch (e) {
    return failed(e.net !== "ECONNREFUSED" ? "go2rtc javob bermadi (127.0.0.1:1984)" : relay.installed ? `go2rtc ishlamayapti (127.0.0.1:1984 yopiq)${relay.error ? ": " + relay.error : ""}` : "go2rtc bu kompyuterga o'rnatilmagan yoki ishga tushirilmagan (127.0.0.1:1984 yopiq)");
  }
  if (r.status === 401 || r.status === 403) return failed("go2rtc API parol bilan himoyalangan — go2rtc.yaml dagi api bo'limidan username va password'ni oling (API faqat shu kompyuterga ochiq bo'lsin)");
  try {
    if (r.status !== 200) throw new Error();
    const data = JSON.parse(r.body.toString("utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    const urls = new Set(devices.map((d) => d.url));
    const names = Object.keys(data);
    const streams = names.filter(streamName).map((name) => ({ name, connected: urls.has(relayUrl(name)) }));
    return { streams, skipped: names.length - streams.length };
  } catch { return failed(`go2rtc kutilmagan javob berdi (${r.status}) — 1984-portda boshqa dastur bo'lishi mumkin`); }
}

/* ── go2rtc'ni ko'tarib turish: dastur papkasida `go2rtc` va `go2rtc.yaml` bo'lsa ── */

const relay = { installed: false, running: false, external: false, error: null };
/** yaml bo'limidagi `listen` qiymati (kerakli darajada sodda o'qish); topilmasa null */
export function yamlListen(yaml, section) {
  const lines = yaml.split(/\r?\n/), at = lines.findIndex((l) => new RegExp(`^["']?${section}["']?\\s*:`).test(l));
  if (at < 0) return null;
  const value = (l) => l.match(/(?:^|[\s{,])["']?listen["']?\s*:\s*(?:"([^"]*)"|'([^']*)'|([^\s,}#]*))/)?.slice(1).find((x) => x !== undefined) ?? null;
  const inline = value(lines[at].slice(lines[at].indexOf(":") + 1));
  if (inline !== null) return inline;
  for (const l of lines.slice(at + 1)) {
    if (/^\s*(#|$)/.test(l)) continue;
    if (!/^\s/.test(l)) break;
    const v = value(l);
    if (v !== null) return v;
  }
  return null;
}
/** Boshqaruv API'si va RTSP faqat shu kompyuterga ochiq bo'lmasa — ishga tushirilmaydi (sukutda go2rtc butun tarmoqqa ochiladi) */
export function yamlProblem(yaml) {
  for (const [section, port] of [["api", 1984], ["rtsp", 8554]]) {
    if (yamlListen(yaml, section) !== `127.0.0.1:${port}`) return `go2rtc.yaml da ${section}: listen: "127.0.0.1:${port}" bo'lishi kerak — aks holda tarmoqdagi hamma ko'ra oladi`;
  }
  return null;
}
async function relayLoop() {
  const bin = file(process.platform === "win32" ? "go2rtc.exe" : "go2rtc"), conf = file("go2rtc.yaml");
  let child = null, born = 0, pause = 2000, startAt = 0, deaf = 0;
  process.on("exit", () => child?.kill("SIGKILL"));
  const alive = () => request("http://127.0.0.1:1984/api", { timeout: 3000 }).then((r) => r.status < 500, () => false);
  for (;;) {
    relay.installed = fs.existsSync(bin) && fs.existsSync(conf);
    const ok = await alive();
    if (child) {
      relay.running = ok;
      deaf = ok ? 0 : deaf + 1;
      if (ok) relay.error = null;
      if (deaf >= 4) { relay.error = "go2rtc javob bermay qoldi — qayta ishga tushirilmoqda"; deaf = 0; child.kill("SIGKILL"); }
    } else {
      relay.running = relay.external = ok; // tashqaridan ishga tushirilgan bo'lsa ikkinchisi ko'tarilmaydi
      if (ok) relay.error = null;
      else if (relay.installed && Date.now() >= startAt) {
        let problem;
        try { problem = yamlProblem(fs.readFileSync(conf, "utf8")); if (process.platform !== "win32") fs.chmodSync(conf, 0o600); } catch (e) { problem = `go2rtc.yaml o'qilmadi (${e.code ?? "xato"})`; }
        relay.error = problem;
        if (!problem) {
          let last = "";
          const p = child = spawn(bin, ["-config", conf], { cwd: DIR, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
          born = Date.now();
          for (const o of [p.stdout, p.stderr]) o.on("data", (c) => { last = (last + c).slice(-4000); });
          const gone = (why) => {
            if (child !== p) return;
            child = null; relay.running = false; deaf = 0;
            if (Date.now() - born > 60_000) pause = 2000;
            startAt = Date.now() + pause; pause = Math.min(pause * 2, 5 * 60_000);
            relay.error = `go2rtc to'xtadi: ${tail(why || last).split("\n").at(-1).slice(0, 200)}`;
            log(relay.error);
          };
          p.on("error", (e) => gone(e.message));
          p.on("exit", () => gone(""));
          log("go2rtc ishga tushirildi");
        }
      }
    }
    await sleep(child ? (relay.running ? 30_000 : 1500) : relay.installed && !relay.external ? 2000 : 30_000);
  }
}

export async function verifyRelay(dev, list = relayStreams, capture = snapshot) {
  const data = await list([]);
  if (data.error) return data.error;
  if (!data.streams.some((x) => relayUrl(x.name) === dev.url)) return "Oqim topilmadi, ro'yxatni yangilang";
  try {
    const frame = await capture({ dev, brand: rtsp, ch: 1 });
    if (frame?.[0] === 0xff && frame[1] === 0xd8) return null;
  } catch { /* FFmpeg xabarida manba manzili bo'lishi mumkin */ }
  return "Tasvir kelmadi. go2rtc oqimini, 8554 portini va FFmpeg'ni tekshiring";
}

export function deviceFrom(b) {
  const local = b.stream !== undefined; // go2rtc oqimi — shu kompyuterning o'zida
  if (b.stream !== undefined) {
    if (!streamName(b.stream)) return { error: "Oqim nomi noto'g'ri" };
    b = { name: b.stream, url: relayUrl(b.stream) };
  }
  const id = randomBytes(5).toString("hex");
  if (b.url) {
    let u; try { u = new URL(String(b.url).trim()); } catch { return { error: "Havola noto'g'ri. Paroldagi maxsus belgilar (@ : / # ?) kodlangan bo'lsin" }; }
    // Faqat tarmoq oqimi: ffmpeg'ga fayl yo'li yoki boshqa protokol berilmasin
    if (!/^rtsps?:$/.test(u.protocol)) return { error: "Havola rtsp:// bilan boshlanishi kerak" };
    if (!local && !isLan(u.hostname)) return { error: NOT_LAN };
    if (!u.username && b.user) { u.username = encodeURIComponent(b.user); u.password = encodeURIComponent(b.pass ?? ""); }
    u.hash = "";
    return { id, kind: "rtsp", host: u.hostname, port: 0, user: "", pass: "", url: u.toString(), name: String(b.name || "Kamera").trim().slice(0, 80) };
  }
  const host = String(b.host || "").trim(), tls = b.https === true || b.https === "on" || Number(b.port) === 443, port = Number(b.port) || (tls ? 443 : 80);
  const rtspPort = Number(b.rtspPort) || 0, channel = Number(b.channel) || 0, kind = !b.kind || b.kind === "auto" ? "" : b.kind;
  if (!isLan(host)) return { error: NOT_LAN };
  if (!int(port, 1, 65535)) return { error: "Port noto'g'ri" };
  if (rtspPort && !int(rtspPort, 1, 65535)) return { error: "RTSP port noto'g'ri" };
  if (channel && !int(channel, 1, 9999)) return { error: "Kanal raqami noto'g'ri" };
  if (kind && !["hikvision", "dahua", "onvif"].includes(kind)) return { error: "Qurilma turi noto'g'ri" };
  return { id, kind, media: 0, host, port, https: tls, user: String(b.user || "").trim(), pass: String(b.pass || ""), ...(rtspPort ? { rtspSet: rtspPort } : {}), ...(channel ? { only: [channel] } : {}) };
}
const NOT_LAN = "Faqat ichki tarmoqdagi IP manzil kiritiladi (masalan 192.168.1.64)";

function localServer() {
  const json = (res, d) => { res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(d)); };
  http.createServer(async (req, res) => {
    // Begona sayt brauzer orqali murojaat qilmasin: aniq Host va maxsus sarlavha (CORS ruxsati berilmaydi)
    const own = [`127.0.0.1:${LOCAL_PORT}`, `localhost:${LOCAL_PORT}`], origin = req.headers.origin;
    if (!own.includes(req.headers.host ?? "") || (origin !== undefined && !own.some((h) => origin === `http://${h}`))) { res.writeHead(403); return res.end(); }
    if (req.url === "/") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY", "Cache-Control": "no-store" }); return res.end(PAGE); }
    if (req.headers["x-insof"] !== "1") { res.writeHead(403); return res.end(); }
    try {
      if (req.method === "GET" && req.url === "/holat") {
        return json(res, { erp, url: cfg.erp, version: VERSION, keyPrint: keyPrint(), go2rtc: relay, devices: [...state.values()].map((s) => ({ id: s.dev.id, name: nameOf(s), host: s.dev.host, brand: s.brand || "—", model: s.model, error: s.error, channels: s.channels.length })) });
      }
      const parts = [];
      let size = 0;
      for await (const c of req) { parts.push(c); size += c.length; if (size > 10_000) { res.writeHead(413); return res.end(); } }
      const b = size ? JSON.parse(Buffer.concat(parts).toString("utf8")) : {};
      if (req.url === "/go2rtc") return json(res, await relayStreams(loadDevices()));
      if (req.url === "/qidir") return json(res, await tasks.qidir());
      if (req.url === "/ochir") { await removeDevice(b.id); return json(res, { note: "O'chirildi" }); }
      if (req.url === "/qosh") {
        const d = deviceFrom(b);
        if (d.error) return json(res, d);
        if (b.stream !== undefined) {
          const error = await verifyRelay(d);
          if (error) return json(res, { error });
        }
        const r = await examine(d);
        const same = [...state.values()].some((s) => sameDevice(d, s.dev));
        if (r.duplicate && !same && b.force !== d.host) return json(res, { error: `Bu kamera allaqachon bor: ${r.duplicate}. Baribir alohida qo'shish uchun tugmani yana bir marta bosing`, force: d.host });
        const { count, updated } = await addDevice(d, r, null, b.name);
        return json(res, { note: updated ? `Bu qurilma avval ulangan edi — sozlamasi yangilandi: ${count} ta kamera` : `Ulandi: ${count} ta kamera` });
      }
      res.writeHead(404); res.end();
    } catch (e) { json(res, { error: e instanceof SyntaxError ? "So'rov noto'g'ri" : scrub(e.message) }); }
  }).listen(LOCAL_PORT, "127.0.0.1", () => log(`Sozlash sahifasi: http://127.0.0.1:${LOCAL_PORT}`));
}

function main() {
  try { cfg = JSON.parse(fs.readFileSync(file("config.json"), "utf8").replace(/^\uFEFF/, "")); } catch { console.error("config.json topilmadi yoki buzilgan — ERP'dan o'rnatish faylini qayta yuklab oling"); process.exit(1); }
  cfg.erp = String(cfg.erp).replace(/\/+$/, "");
  // Kalit va tasvir ochiq tarmoqdan o'tmasin (lokal sinovdan tashqari)
  if (!/^https:\/\//.test(cfg.erp) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(cfg.erp)) { console.error("ERP manzili https:// bo'lishi kerak"); process.exit(1); }
  ffmpeg = cfg.ffmpeg || "ffmpeg";
  const major = Number(spawnSync(ffmpeg, ["-version"], { windowsHide: true, timeout: 10_000 }).stdout?.toString().match(/version n?(\d+)\./)?.[1]);
  if (major && major < 5) { oldFfmpeg = true; log("ffmpeg", OLD_FFMPEG); }
  process.on("unhandledRejection", (e) => log("xato", e?.message ?? e));
  const quit = () => {
    for (const s of [...live.values()]) s.stop();
    // Burilayotgan kamera aylanib qolmasin
    void Promise.race([Promise.allSettled([...moving.keys()].map((ref) => move(ref, 0, 0, 0))), sleep(400)]).then(() => process.exit(0));
  };
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, quit);
  // Nazoratchi to'xtatilsa (vazifa o'chirilsa) ishchi yetim qolib ketmasin
  process.on("disconnect", quit);
  log(`Insof Kamera ${VERSION}`);
  try { loadState(); } catch { log("Saqlangan qurilmalar ro'yxatini ochib bo'lmadi — qurilmani sozlash sahifasida qayta ulang"); }
  localServer();
  void checkLoop(); void commandLoop(); void shotLoop(); void recordLoop(); void relayLoop();
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(SELF)) { if (process.argv.includes("--ish")) main(); else supervise(); }
