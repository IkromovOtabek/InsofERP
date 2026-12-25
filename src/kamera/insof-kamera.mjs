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
 * Sozlama papkasi: INSOF_KAMERA_DIR yoki dastur turgan papka (config.json, kalit.bin, qurilmalar.enc).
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
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";

export const VERSION = "1.3.0";
const DIR = process.env.INSOF_KAMERA_DIR || path.dirname(fileURLToPath(import.meta.url));
const LOCAL_PORT = Number(process.env.INSOF_KAMERA_PORT) || 8377;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Manzildagi login/parol jurnalga tushmasin */
export const scrub = (s) => String(s).replace(/:\/\/[^/\s]*@/g, "://***@");
const log = (...a) => {
  const line = [new Date().toISOString(), ...a.map(scrub)].join(" ");
  console.log(line);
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
/** @returns {{id:string,kind:string,host:string,port:number,user:string,pass:string,url?:string,name?:string}[]} */
export function loadDevices() {
  let raw;
  try { raw = fs.readFileSync(file("qurilmalar.enc")); } catch { return []; }
  const d = createDecipheriv("aes-256-gcm", secretKey(), raw.subarray(0, 12));
  d.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString("utf8"));
}
export function saveDevices(list) {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", secretKey(), iv);
  const ct = Buffer.concat([c.update(JSON.stringify(list), "utf8"), c.final()]);
  writePrivate("qurilmalar.enc", Buffer.concat([iv, c.getAuthTag(), ct]));
}

/* ───────────── HTTP (Digest / Basic) ───────────── */

const md5 = (s) => createHash("md5").update(s).digest("hex");

function request(url, { method = "GET", headers = {}, body, timeout = 8000, max = 8e6 } = {}) {
  return new Promise((ok, fail) => {
    const u = new URL(url);
    const req = (u.protocol === "https:" ? https : http).request(u, {
      method, headers: body ? { "Content-Length": Buffer.byteLength(body), ...headers } : headers,
      // Registratorlarning HTTPS sertifikati o'zi imzolagan bo'ladi (faqat ichki tarmoq); ERP uchun fetch ishlatiladi
      rejectUnauthorized: false,
    }, (res) => {
      const parts = [];
      let size = 0;
      res.on("data", (c) => { size += c.length; if (size > max) req.destroy(new Error("Javob juda katta")); else parts.push(c); });
      res.on("end", () => ok({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }));
      res.on("error", fail);
    });
    req.setTimeout(timeout, () => req.destroy(new Error("Qurilma javob bermadi")));
    req.on("error", fail);
    req.end(body);
  });
}

export function digestHeader(challenge, method, uri, user, pass, cnonce = randomBytes(8).toString("hex")) {
  const p = {};
  for (const m of challenge.matchAll(/(\w+)=(?:"([^"]*)"|([^\s,]+))/g)) p[m[1].toLowerCase()] = m[2] ?? m[3];
  const algo = (p.algorithm || "MD5").toUpperCase();
  const h = algo.startsWith("SHA-256") ? (s) => createHash("sha256").update(s).digest("hex") : md5;
  const ha1 = h(`${user}:${p.realm}:${pass}`), ha2 = h(`${method}:${uri}`);
  const qop = p.qop?.split(",").map((x) => x.trim()).includes("auth") ? "auth" : null;
  const nc = "00000001";
  const response = qop ? h(`${ha1}:${p.nonce}:${nc}:${cnonce}:${qop}:${ha2}`) : h(`${ha1}:${p.nonce}:${ha2}`);
  return `Digest username="${user}", realm="${p.realm}", nonce="${p.nonce}", uri="${uri}", response="${response}"`
    + (p.algorithm ? `, algorithm=${p.algorithm}` : "") + (qop ? `, qop=${qop}, nc=${nc}, cnonce="${cnonce}"` : "") + (p.opaque ? `, opaque="${p.opaque}"` : "");
}

class AuthError extends Error { constructor() { super("Login yoki parol noto'g'ri"); this.auth = true; } }

/** Parolli so'rov. Noto'g'ri parolda darhol to'xtaydi: registrator 5–7 xato urinishdan keyin hisobni qulflaydi. */
async function authed(dev, uri, opt = {}) {
  const url = `${dev.https ? "https" : "http"}://${dev.host}:${dev.port}${uri}`;
  const method = opt.method || "GET";
  const first = await request(url, opt);
  if (first.status !== 401) return first;
  const ch = [first.headers["www-authenticate"]].flat().filter(Boolean).join(", ");
  const auth = /digest/i.test(ch) ? digestHeader(ch.slice(ch.toLowerCase().indexOf("digest")), method, uri, dev.user, dev.pass)
    : "Basic " + Buffer.from(`${dev.user}:${dev.pass}`).toString("base64");
  const r = await request(url, { ...opt, headers: { ...opt.headers, Authorization: auth } });
  if (r.status === 401 || r.status === 403) throw new AuthError();
  return r;
}

/* ───────────── XML (registrator javoblari uchun yetarli) ───────────── */

const unxml = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export const tags = (xml, name) => [...xml.matchAll(new RegExp(`<(?:[\\w-]+:)?${name}(\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?${name}>`, "g"))].map((m) => ({ attr: m[1] || "", text: m[2] }));
export const tag = (xml, name) => { const t = tags(xml, name)[0]; return t ? unxml(t.text.trim()) : null; };

/* ───────────── Brendlar ───────────── */

const rtspBase = (d) => `rtsp://${encodeURIComponent(d.user)}:${encodeURIComponent(d.pass)}@${d.host}:${d.rtspPort || 554}`;

/** Registrator soatidagi «devor vaqti»: 2026-12-25T15:00:00 → bo'laklar (yil, oy, …) */
const wallParts = (ms) => new Date(ms).toISOString().slice(0, 19).split(/[-T:]/);

/** Har brend: probe() → modeli yoki null; channels() → [{ch, name, online}]; rtsp(); shot() */
const hikvision = {
  label: "Hikvision",
  async probe(d) {
    const r = await authed(d, "/ISAPI/System/deviceInfo");
    const x = r.body.toString("utf8");
    return r.status === 200 && /<DeviceInfo/.test(x) ? tag(x, "model") || "Hikvision" : null;
  },
  async channels(d) {
    const get = async (uri) => { const r = await authed(d, uri); return r.status === 200 ? r.body.toString("utf8") : ""; };
    const out = new Map();
    const video = tags(await get("/ISAPI/Security/adminAccesses"), "AdminAccessProtocol").find((x) => tag(x.text, "protocol") === "RTSP");
    d.rtspPort = Number(video && tag(video.text, "portNo")) || 554;
    // Analog kirishlar (DVR) yoki yakka kamera
    for (const { text: c } of tags(await get("/ISAPI/System/Video/inputs/channels"), "VideoInputChannel")) {
      const ch = Number(tag(c, "id"));
      if (ch && tag(c, "videoInputEnabled") !== "false") out.set(ch, { ch, name: tag(c, "name") || `Kamera ${ch}`, online: !/NO\s*VIDEO/i.test(tag(c, "resDesc") || "") });
    }
    // NVR'ga tarmoqdan ulangan kameralar
    const online = new Map(tags(await get("/ISAPI/ContentMgmt/InputProxy/channels/status"), "InputProxyChannelStatus").map(({ text: c }) => [Number(tag(c, "id")), tag(c, "online") === "true"]));
    for (const { text: c } of tags(await get("/ISAPI/ContentMgmt/InputProxy/channels"), "InputProxyChannel")) {
      const ch = Number(tag(c, "id"));
      if (ch) out.set(ch, { ch, name: tag(c, "name") || `Kamera ${ch}`, online: online.get(ch) ?? null });
    }
    return [...out.values()];
  },
  rtsp: (d, ch, main) => `${rtspBase(d)}/Streaming/Channels/${ch}0${main ? 1 : 2}`,
  shotUri: (ch) => `/ISAPI/Streaming/channels/${ch}01/picture`,
  clock: async (d) => tag((await authed(d, "/ISAPI/System/time")).body.toString("utf8"), "localTime"),
  // Registrator vaqtni mahalliy soatda kutadi (oxiridagi Z shunchaki shakl)
  playback: (d, ch, from, to) => { const f = (ms) => { const [y, m, k, h, i, s] = wallParts(ms); return `${y}${m}${k}T${h}${i}${s}Z`; }; return `${rtspBase(d)}/Streaming/tracks/${ch}01?starttime=${f(from)}&endtime=${f(to)}`; },
};

const dahua = {
  label: "Dahua",
  async probe(d) {
    const r = await authed(d, "/cgi-bin/magicBox.cgi?action=getSystemInfo");
    const x = r.body.toString("utf8");
    return r.status === 200 && /serialNumber=/i.test(x) ? x.match(/(?:updateSerial|deviceType)=(.+)/)?.[1].trim() || "Dahua" : null;
  },
  async channels(d) {
    const r = await authed(d, "/cgi-bin/configManager.cgi?action=getConfig&name=ChannelTitle");
    const names = [...r.body.toString("utf8").matchAll(/ChannelTitle\[(\d+)\]\.Name=(.*)/g)].map((m) => ({ ch: Number(m[1]) + 1, name: m[2].trim() || `Kamera ${Number(m[1]) + 1}` }));
    const conf = await authed(d, "/cgi-bin/configManager.cgi?action=getConfig&name=RTSP");
    d.rtspPort = Number(conf.body.toString("utf8").match(/RTSP\.Port=(\d+)/)?.[1]) || 554;
    // Ulangan-ulanmaganini hamma model ham bermaydi — bo'lmasa noma'lum (null)
    const st = new Map();
    try {
      const s = await authed(d, "/cgi-bin/api/LogicDeviceManager/getCameraState", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ uniqueChannels: [-1] }) });
      for (const x of JSON.parse(s.body.toString("utf8")).states ?? []) st.set(x.channel + 1, x.connectionState === "Connected" ? true : x.connectionState === "Empty" ? "empty" : false);
    } catch (e) { if (e.auth) throw e; }
    return names.filter((c) => st.get(c.ch) !== "empty").map((c) => ({ ...c, online: st.get(c.ch) ?? null }));
  },
  rtsp: (d, ch, main) => `${rtspBase(d)}/cam/realmonitor?channel=${ch}&subtype=${main ? 0 : 1}`,
  shotUri: (ch) => `/cgi-bin/snapshot.cgi?channel=${ch}`,
  clock: async (d) => (await authed(d, "/cgi-bin/global.cgi?action=getCurrentTime")).body.toString("utf8").match(/result\s*=\s*(.+)/)?.[1].trim(),
  playback: (d, ch, from, to) => { const f = (ms) => wallParts(ms).join("_"); return `${rtspBase(d)}/cam/playback?channel=${ch}&subtype=0&starttime=${f(from)}&endtime=${f(to)}`; },
};

/** ONVIF: brendi noma'lum qurilmalar. Parol WS-Security digest bilan (ochiq yuborilmaydi). */
async function onvifCall(d, uri, body, skew = 0, strict = true) {
  const nonce = randomBytes(16), created = new Date(Date.now() + skew).toISOString();
  const digest = createHash("sha1").update(Buffer.concat([nonce, Buffer.from(created + d.pass)])).digest("base64");
  const wsse = "http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss";
  const head = d.user ? `<s:Header><Security s:mustUnderstand="1" xmlns="${wsse}-wssecurity-secext-1.0.xsd"><UsernameToken><Username>${esc(d.user)}</Username><Password Type="${wsse}-username-token-profile-1.0#PasswordDigest">${digest}</Password><Nonce>${nonce.toString("base64")}</Nonce><Created xmlns="${wsse}-wssecurity-utility-1.0.xsd">${created}</Created></UsernameToken></Security></s:Header>` : "";
  const r = await authed(d, uri, {
    method: "POST", headers: { "Content-Type": "application/soap+xml; charset=utf-8" },
    body: `<?xml version="1.0" encoding="UTF-8"?><s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope">${head}<s:Body>${body}</s:Body></s:Envelope>`,
  });
  const x = r.body.toString("utf8");
  if ((strict && r.status === 403) || /NotAuthorized|Sender not authorized/i.test(x)) throw new AuthError();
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
    const width = Number(tag(tags(p.text, v2 ? "VideoEncoder" : "VideoEncoderConfiguration")[0]?.text || "", "Width")) || 0;
    if (!bySource.has(src)) bySource.set(src, []);
    bySource.get(src).push({ token: unxml(token), width });
  }
  const uris = {};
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
    out.push({ ch, name: `Kamera ${ch}`, online: null });
  }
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
    if (!addr) throw firstError || new Error("ONVIF video profili topilmadi. Media xizmati va ko'rish huquqini tekshiring");
    const { out, uris } = await mediaChannels(d, pathOf(addr), true);
    if (!out.length) throw new Error("Media2 orqali RTSP oqimi topilmadi");
    d.uris = uris;
    d.media = 2;
    return out;
  },
  rtsp(d, ch, main) {
    const u = new URL(d.uris?.[ch]?.[main ? "main" : "sub"]);
    u.hostname = d.host; // ayrim qurilmalar ichki (boshqa) manzilni qaytaradi
    u.username = encodeURIComponent(d.user); u.password = encodeURIComponent(d.pass);
    return u.toString();
  },
};

/** Qo'lda kiritilgan RTSP havola */
const rtsp = { label: "RTSP", probe: async () => "RTSP havola", channels: async (d) => [{ ch: 1, name: d.name || "Kamera", online: null }], rtsp: (d) => d.url };

export const BRANDS = { hikvision, dahua, onvif, rtsp };

/** Brendni aniqlash: avval parolsiz (manzil bormi), parol faqat mos brendga bir marta yuboriladi. */
export async function identify(d) {
  if (d.kind === "rtsp") return "RTSP havola";
  const plain = async (uri, opt) => { try { return await request(`${d.https ? "https" : "http"}://${d.host}:${d.port}${uri}`, { timeout: 5000, ...opt }); } catch (e) { return { status: 0, error: e, headers: {}, body: Buffer.alloc(0) }; } };
  const hik = await plain("/ISAPI/System/deviceInfo");
  if (hik.status === 0) throw new Error(`${d.host}:${d.port} javob bermadi — manzil va portni tekshiring`);
  const known = d.kind && BRANDS[d.kind] ? [d.kind] : [];
  if (!known.length) {
    const none = await plain(`/yoq-${randomBytes(4).toString("hex")}`); // hamma yo'lga 401 beradigan qurilma brendni aldamasin
    const has = (r) => (r.status === 401 || r.status === 200) && r.status !== none.status;
    if (has(hik)) known.push("hikvision");
    else if (has(await plain("/cgi-bin/magicBox.cgi?action=getSystemInfo"))) known.push("dahua");
    known.push("onvif");
  }
  for (const k of known) {
    const model = await BRANDS[k].probe(d);
    if (model) { d.kind = k; return model; }
  }
  throw new Error("Qurilma topildi, lekin kamera protokoli aniqlanmadi. Registratorda ONVIF yoki ISAPI yoqilganini tekshiring");
}

/* ───────────── Tarmoqdan qidirish (faqat sozlash sahifasidagi tugma bosilganda) ───────────── */

const v4 = () => Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === "IPv4" && !i.internal);

function multicast(addr, port, payload, parse, ms = 3000) {
  return new Promise((done) => {
    const found = [], socks = [];
    for (const i of v4()) {
      const s = dgram.createSocket({ type: "udp4", reuseAddr: true });
      socks.push(s);
      s.on("message", (m, r) => { try { const x = parse(m, r.address); if (x) found.push(x); } catch { /* begona paket */ } });
      s.on("error", () => { /* bu tarmoq kartasida multicast yo'q */ });
      s.bind(0, i.address, () => { try { s.setMulticastInterface(i.address); s.setMulticastTTL(2); s.send(payload, port, addr, () => {}); } catch { /* shu karta o'tkazib yuboriladi */ } });
    }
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
  return { host: u.hostname, port: Number(u.port) || 80, kind: null, model };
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
export async function discover() {
  const ws = `<?xml version="1.0" encoding="UTF-8"?><e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:dn="http://www.onvif.org/ver10/network/wsdl"><e:Header><w:MessageID>uuid:${randomUUID()}</w:MessageID><w:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To><w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header><e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>`;
  const sadp = `<?xml version="1.0" encoding="utf-8"?><Probe><Uuid>${randomUUID().toUpperCase()}</Uuid><Types>inquiry</Types></Probe>`;
  const lists = await Promise.all([
    multicast("239.255.255.250", 37020, sadp, parseSadp),
    multicast("239.255.255.251", 37810, dahuaPacket(), parseDahua),
    multicast("239.255.255.250", 3702, ws, parseOnvif),
    sweep(),
  ]);
  const by = new Map();
  for (const x of lists.flat()) { const o = by.get(x.host); if (!o) by.set(x.host, x); else { o.kind ||= x.kind; o.model ||= x.model; } }
  // Registratorlar kameralardan oldin tursin: modelida NVR/DVR/XVR yoki Hikvision DS-7/8/9…
  const rec = (x) => /NVR|DVR|XVR|DS-[789]\d{3}|DS-H|DHI?-/i.test(x.model) ? 0 : 1;
  return [...by.values()].sort((a, b) => rec(a) - rec(b) || a.host.localeCompare(b.host, "en", { numeric: true }));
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
/** Bo'lak kalit kadrdan boshlanadimi (yangi ko'ruvchi faqat shundan ulana oladi) */
export function startsWithKey(moof) {
  const traf = box(moof, ["moof", "traf"]);
  if (!traf) return false;
  const tr = box(traf, ["trun"]), tf = box(traf, ["tfhd"]);
  if (!tr || !tf) return false;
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
      if (type === "moov") { const data = Buffer.concat([...this.held, b]); this.held = []; this.inited = true; out.push({ init: true, data, codec: codecOf(data) }); }
      else if (type === "mdat") { const data = Buffer.concat([...this.held, b]); const key = startsWithKey(this.held.at(-1) ?? data); this.held = []; out.push({ init: false, data, key }); }
      else if (type === "ftyp" || type === "moof" || type === "styp") this.held.push(b);
    }
    return out;
  }
}

/* ───────────── ERP bilan aloqa ───────────── */

let cfg = null;
let ffmpeg = "ffmpeg";
/** id → { dev, model, error, auth, channels } */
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
  const i = ref.lastIndexOf(":");
  const s = state.get(ref.slice(0, i));
  return s && !s.auth && s.channels.some((c) => c.ch === Number(ref.slice(i + 1))) ? { s, dev: s.dev, brand: BRANDS[s.dev.kind], ch: Number(ref.slice(i + 1)) } : null;
}

/** Registratorni tekshirish. Parol xato bo'lsa — odam to'g'rilaguncha qayta urinilmaydi (qulflanmasin). */
async function check(dev) {
  const s = state.get(dev.id) ?? { dev, model: "", error: null, auth: false, channels: [] };
  s.dev = dev;
  state.set(dev.id, s);
  if (s.auth) return s;
  try {
    s.model = await identify(dev);
    s.channels = await BRANDS[dev.kind].channels(dev);
    s.error = s.channels.length ? null : "Kanallar topilmadi";
  } catch (e) { s.error = e.message; s.auth = !!e.auth; for (const c of s.channels) c.online = false; }
  return s;
}
let reported = "";
async function report(force) {
  if (!known) return;
  const body = JSON.stringify({
    version: VERSION, platform: `${os.type()} ${os.release()}`,
    recorders: [...state.values()].map((s) => ({ id: s.dev.id, brand: BRANDS[s.dev.kind]?.label ?? "", model: s.model, host: s.dev.host || "", error: s.error, channels: s.channels.length })),
    // Vaqtincha javob bermagan registrator kameralari ro'yxatdan tushmaydi — «aloqa yo'q» bo'lib turadi
    cameras: [...state.values()].flatMap((s) => s.channels.map((c) => ({ ref: refOf(s.dev.id, c.ch), name: c.name, online: c.online }))),
  });
  if (!force && body === reported) return;
  const r = await api("holat", { method: "POST", headers: { "Content-Type": "application/json" }, body });
  if (!r.ok) throw new Error(`ERP javobi: ${r.status}`);
  reported = body;
}
/** Hamma saqlangan registrator birinchi so'rovdayoq ro'yxatda bo'lsin: ERP yo'q registrator kameralarini o'chiradi */
let known = false;
function loadState() {
  for (const dev of loadDevices()) state.set(dev.id, { dev, model: "", error: "Tekshirilmoqda", auth: false, channels: [] });
  known = true;
}
async function checkLoop() {
  for (let n = 0; ; n++) {
    await pool(loadDevicesSafe(), 4, check);
    try { await report(n % 5 === 0); } catch (e) { erp.ok = false; erp.error = e.message; }
    await sleep(60_000);
  }
}
function loadDevicesSafe() {
  try { return loadDevices(); } catch { log("Qurilmalar faylini ochib bo'lmadi"); return []; }
}

/* ── Surat ── */
function run(args, input, max = 3e6, ms = 15_000) {
  return new Promise((ok, fail) => {
    const p = spawn(ffmpeg, ["-hide_banner", "-loglevel", "error", ...args], { windowsHide: true });
    const out = []; let n = 0, err = "";
    const t = setTimeout(() => p.kill("SIGKILL"), ms);
    p.stdout.on("data", (c) => { n += c.length; if (n < max) out.push(c); });
    p.stderr.on("data", (c) => { err = (err + c).slice(-400); });
    p.on("error", (e) => { clearTimeout(t); fail(e.code === "ENOENT" ? new Error("ffmpeg topilmadi — o'rnatish faylini qayta ishga tushiring") : e); });
    p.on("close", (c) => { clearTimeout(t); if (c === 0 && n) ok(Buffer.concat(out)); else fail(new Error(scrub(err.trim()) || "Kameradan tasvir kelmadi")); });
    p.stdin.on("error", () => {});
    p.stdin.end(input);
  });
}
const RTSP_IN = (url) => [...(/^rtsps?:/i.test(url) ? ["-rtsp_transport", "tcp", "-timeout", "10000000"] : []), "-i", url];
const SMALL = ["-frames:v", "1", "-vf", "scale='min(640,iw)':-2", "-q:v", "6", "-f", "image2pipe", "-c:v", "mjpeg", "pipe:1"];
async function snapshot({ dev, brand, ch }) {
  if (brand.shotUri) {
    const r = await authed(dev, brand.shotUri(ch), { timeout: 10_000 }).catch((e) => { if (e.auth) throw e; return null; });
    if (r?.status === 200 && r.body[0] === 0xff && r.body[1] === 0xd8) return r.body.length < 90_000 ? r.body : run(["-f", "image2pipe", "-c:v", "mjpeg", "-i", "pipe:0", ...SMALL], r.body);
  }
  return run([...RTSP_IN(brand.rtsp(dev, ch, false)), ...SMALL]);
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
        .catch((e) => { shotAt.set(ref, Date.now() + 20_000); if (e.auth) { cam.s.auth = true; cam.s.error = e.message; } log("surat", ref, e.message); })
        .finally(() => shooting.delete(ref));
    }
    await sleep(500);
  }
}

/* ── Eski yozuv ── */
const clocks = new Map();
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
/** `from`/`to` (ms) berilsa — jonli emas, registratordagi yozuv */
function startStream({ sid, ref, main, h264, from, to }) {
  const cam = find(ref);
  const send = (q, body, headers = {}) => api(`oqim?sid=${sid}&${q}`, { method: "POST", headers: { "Content-Type": "application/octet-stream", ...headers }, body });
  if (!cam) { void send("xato=" + encodeURIComponent("Kamera registratorda topilmadi")).catch(() => {}); return; }
  if (from && !cam.brand.playback) { void send("xato=" + encodeURIComponent("Bu registrator yozuvini ERP'dan ochib bo'lmaydi (faqat Hikvision va Dahua)")).catch(() => {}); return; }
  let source = from ? "" : cam.brand.rtsp(cam.dev, cam.ch, main);
  const video = h264
    ? ["-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency", "-pix_fmt", "yuv420p", "-vf", "scale='min(1280,iw)':-2", "-g", "50", "-b:v", "900k", "-maxrate", "1200k", "-bufsize", "2400k"]
    : ["-c:v", "copy"];
  // H.265 brauzerda (ayniqsa Safari) faqat `hvc1` belgisi bilan ochiladi; H.264 ga bu belgi berilsa ffmpeg xato qaytaradi
  const args = (tagged) => ["-hide_banner", "-loglevel", "error", "-fflags", "+genpts+nobuffer", ...(from ? ["-re"] : []), ...RTSP_IN(source), "-map", "0:v:0", "-an",
    ...video, ...(tagged ? ["-tag:v", "hvc1"] : []), "-movflags", "+frag_keyframe+empty_moov+default_base_moof", "-frag_duration", "500000", "-f", "mp4", "pipe:1"];
  const memo = `${ref}:${from ? "yozuv" : main}`;
  let stopped = false, proc;
  const stop = () => { if (stopped) return; stopped = true; live.delete(sid); proc?.kill("SIGKILL"); };
  live.set(sid, { stop });
  const begin = (tagged) => {
    const cut = new Fragmenter(), queue = [];
    let skip = false, retag = false, err = "", sending = false, got = false, seq = 0;
    const child = proc = spawn(ffmpeg, args(tagged), { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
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
    };
    child.stdout.on("data", (c) => {
      try {
        for (const f of cut.push(c)) {
          if (f.codec?.startsWith("hvc1") && !tagged) { hevc.add(memo); retag = true; child.kill("SIGKILL"); return; }
          got = true;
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
    child.stderr.on("data", (c) => { err = (err + c).slice(-400); });
    child.on("error", (e) => { err = e.code === "ENOENT" ? "ffmpeg topilmadi" : e.message; });
    child.on("close", () => {
      if (stopped) return;
      if (retag) return begin(true);
      if (tagged && !got) hevc.delete(memo); // registratorda kodek almashgan bo'lishi mumkin — keyingi safar belgisiz
      log("oqim to'xtadi", ref, err.trim());
      stop();
      void send("xato=" + encodeURIComponent(/401|Unauthorized/i.test(err) ? "Registrator parolni qabul qilmadi" : from ? (got ? "Yozuv tugadi" : "Bu vaqtda yozuv topilmadi") : got ? "Kamera aloqasi uzildi" : "Kameradan video kelmadi")).catch(() => {});
    });
  };
  if (!from) return begin(!h264 && hevc.has(memo));
  clockOffset(cam).then((off) => {
    if (stopped) return;
    source = cam.brand.playback(cam.dev, cam.ch, from + off, to + off);
    begin(!h264 && hevc.has(memo));
  }).catch((e) => {
    if (e.auth) { cam.s.auth = true; cam.s.error = e.message; }
    stop();
    void send("xato=" + encodeURIComponent(e.auth ? "Registrator parolni qabul qilmadi" : "Registrator javob bermadi")).catch(() => {});
  });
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
      for (const s of d.streams) if (!live.has(s.sid)) startStream(s);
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
  if (live.size && Date.now() - updateSince < 6 * 3_600_000) return;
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
.row{display:flex;gap:12px;align-items:center;justify-content:space-between;padding:10px 0;border-top:1px solid #f1f5f9}.two{display:grid;grid-template-columns:2fr 1fr;gap:12px}
.ok{color:#047857}.bad{color:#b91c1c}.m{color:#64748b;font-size:13px}details{margin-top:12px}</style>
<main><h1>Insof Kamera</h1><p id="erp" class="m">Tekshirilmoqda…</p>
<section><h2>Ulangan qurilmalar</h2><div id="list" class="m">—</div></section>
<section><h2>Qurilma qo'shish</h2><button id="find">Tarmoqdan qidirish</button> <span id="fm" class="m"></span><div id="found"></div>
<form id="add"><div class="two"><div><label>IP manzil</label><input name="host" required placeholder="192.168.1.64"></div><div><label>Port</label><input name="port" value="80" inputmode="numeric"></div></div>
<label>Login</label><input name="user" value="admin" autocomplete="off"><label>Parol</label><input name="pass" type="password" autocomplete="new-password">
<p class="m">Parol faqat shu kompyuterda shifrlangan holda saqlanadi, ERP'ga yuborilmaydi.</p><button>Ulash</button> <span id="am"></span></form>
<details><summary>go2rtc orqali ulash</summary>
<p class="m">Shu kompyuterda ishlayotgan go2rtc oqimlarini tanlang. Ulashdan oldin bir kadr tekshiriladi. Faqat jonli tasvir va suratlar.</p>
<button class="g" id="streams">Oqimlarni olish</button><p id="streamMsg" class="m"></p><div id="streamList"></div></details>
<details><summary class="m">Alohida RTSP havola bilan qo'shish</summary><form id="rt"><label>Nomi</label><input name="name" required><label>RTSP havola</label><input name="url" required placeholder="rtsp://login:parol@192.168.1.70:554/..."><p><button class="g">Qo'shish</button> <span id="rm"></span></p></form></details></section></main>
<script>
const $=(i)=>document.getElementById(i),api=async(p,b)=>{const r=await fetch(p,{method:b?"POST":"GET",headers:{"X-Insof":"1","Content-Type":"application/json"},body:b?JSON.stringify(b):undefined});return r.json()};
const el=(t,c,x)=>{const e=document.createElement(t);if(c)e.className=c;if(x!=null)e.textContent=x;return e};
async function load(){const d=await api("/holat");$("erp").textContent=d.erp.ok?"ERP bilan ulangan: "+d.url:d.erp.error;$("erp").className=d.erp.ok?"ok":"bad";
const l=$("list");l.replaceChildren();if(!d.devices.length)l.textContent="Hali qurilma qo'shilmagan";
for(const x of d.devices){const r=el("div","row"),a=el("div");a.append(el("b","",x.name),el("div","m",x.brand+(x.model?" · "+x.model:"")+" · "+x.channels+" ta kamera"));if(x.error)a.append(el("div","bad",x.error));
const b=el("button","g","O'chirish");b.onclick=async()=>{if(confirm("Qurilma o'chirilsinmi?")){await api("/ochir",{id:x.id});load()}};r.append(a,b);l.append(r)}}
$("find").onclick=async()=>{$("find").disabled=true;$("fm").textContent="Qidirilmoqda, 10–20 soniya…";const d=await api("/qidir",{});$("find").disabled=false;$("fm").textContent=d.length?d.length+" ta qurilma topildi":"Topilmadi — IP manzilni qo'lda kiriting";
$("found").replaceChildren(...d.map(x=>{const r=el("div","row"),a=el("div");a.append(el("b","",x.host),el("div","m",[x.kind,x.model].filter(Boolean).join(" · ")||"kamera yoki registrator"));const b=el("button","g","Tanlash");b.onclick=()=>{const f=$("add");f.host.value=x.host;f.port.value=x.port;f.pass.focus()};r.append(a,b);return r}))};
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
const send=(f,m,p)=>f.onsubmit=async(e)=>{e.preventDefault();const b=f.querySelector("button");b.disabled=true;m.className="m";m.textContent="Ulanmoqda…";const d=await api(p,Object.fromEntries(new FormData(f)));b.disabled=false;m.className=d.error?"bad":"ok";m.textContent=d.error||d.note;if(!d.error){f.reset();load()}};
send($("add"),$("am"),"/qosh");send($("rt"),$("rm"),"/qosh");load();setInterval(load,5000);
</script></html>`;

// go2rtc manba URL va parollarini brauzerga uzatmaymiz. Faqat lokal, nomlangan RTSP oqimlari.
const streamName = (name) => typeof name === "string" && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,79}$/.test(name);
const relayUrl = (name) => `rtsp://127.0.0.1:8554/${name}`;
export async function relayStreams(devices, get = request) {
  try {
    const r = await get("http://127.0.0.1:1984/api/streams", { timeout: 4000, max: 2e6 });
    if (r.status !== 200) throw new Error();
    const data = JSON.parse(r.body.toString("utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    const urls = new Set(devices.map((d) => d.url));
    const names = Object.keys(data);
    const streams = names.filter(streamName).map((name) => ({ name, connected: urls.has(relayUrl(name)) }));
    return { streams, skipped: names.length - streams.length };
  } catch {
    return { error: "go2rtc javob bermadi. Shu kompyuterda 127.0.0.1:1984 API ishlashini tekshiring" };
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
  if (b.stream !== undefined) {
    if (!streamName(b.stream)) return { error: "Oqim nomi noto'g'ri" };
    b = { name: b.stream, url: relayUrl(b.stream) };
  }
  const id = randomBytes(5).toString("hex");
  if (b.url) {
    let u; try { u = new URL(String(b.url).trim()); } catch { return { error: "Havola noto'g'ri" }; }
    // Faqat tarmoq oqimi: ffmpeg'ga fayl yo'li yoki boshqa protokol berilmasin
    if (!/^rtsps?:$/.test(u.protocol)) return { error: "Havola rtsp:// bilan boshlanishi kerak" };
    return { id, kind: "rtsp", host: u.hostname, port: 0, user: "", pass: "", url: u.toString(), name: String(b.name || "Kamera").trim().slice(0, 80) };
  }
  const host = String(b.host || "").trim(), port = Number(b.port) || 80;
  if (!/^[\w.-]{1,253}$/.test(host)) return { error: "IP manzil noto'g'ri" };
  if (port < 1 || port > 65535) return { error: "Port noto'g'ri" };
  return { id, kind: "", media: 0, host, port, https: port === 443, user: String(b.user || "").trim(), pass: String(b.pass || "") };
}

function localServer() {
  const json = (res, d) => { res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(d)); };
  http.createServer(async (req, res) => {
    // Begona sayt brauzer orqali murojaat qilmasin: aniq Host va maxsus sarlavha (CORS ruxsati berilmaydi)
    if (![`127.0.0.1:${LOCAL_PORT}`, `localhost:${LOCAL_PORT}`].includes(req.headers.host ?? "")) { res.writeHead(403); return res.end(); }
    if (req.url === "/") { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "X-Frame-Options": "DENY", "Cache-Control": "no-store" }); return res.end(PAGE); }
    if (req.headers["x-insof"] !== "1") { res.writeHead(403); return res.end(); }
    try {
      if (req.method === "GET" && req.url === "/holat") {
        return json(res, { erp, url: cfg.erp, devices: [...state.values()].map((s) => ({ id: s.dev.id, name: s.dev.name || s.dev.host, brand: BRANDS[s.dev.kind]?.label || "—", model: s.model, error: s.error, channels: s.channels.length })) });
      }
      let raw = "";
      for await (const c of req) { raw += c; if (raw.length > 10_000) { res.writeHead(413); return res.end(); } }
      const b = raw ? JSON.parse(raw) : {};
      if (req.url === "/go2rtc") return json(res, await relayStreams(loadDevices()));
      if (req.url === "/qidir") return json(res, await discover());
      if (req.url === "/ochir") {
        saveDevices(loadDevices().filter((d) => d.id !== b.id)); state.delete(b.id);
        await report(true).catch(() => {});
        return json(res, { note: "O'chirildi" });
      }
      if (req.url === "/qosh") {
        const d = deviceFrom(b);
        if (d.error) return json(res, d);
        if (b.stream !== undefined) {
          const error = await verifyRelay(d);
          if (error) return json(res, { error });
        }
        // Shu manzil qayta kiritilsa (masalan parol almashgan) — eskisining o'rniga, kameralar nomi va tartibi saqlanadi
        const list = loadDevices();
        const old = d.kind === "rtsp" ? list.find((x) => x.url === d.url)
          : list.find((x) => x.host === d.host && x.port === d.port);
        if (old) d.id = old.id;
        if (old?.kind === "onvif") d.media = old.media ?? 1;
        if (!old && list.length >= 50) return json(res, { error: "Bitta dasturga 50 tagacha qurilma ulash mumkin" });
        const prev = state.get(d.id);
        state.delete(d.id);
        const s = await check(d);
        if (s.error) { if (prev) state.set(d.id, prev); else state.delete(d.id); return json(res, { error: s.error }); }
        const keep = { ...d };
        delete keep.uris; delete keep.skew; // har ulanishda qayta olinadi
        saveDevices([...loadDevices().filter((x) => x.id !== d.id), keep]);
        known = true;
        await report(true).catch(() => {});
        return json(res, { note: `Ulandi: ${s.channels.length} ta kamera` });
      }
      res.writeHead(404); res.end();
    } catch (e) { json(res, { error: e.message }); }
  }).listen(LOCAL_PORT, "127.0.0.1", () => log(`Sozlash sahifasi: http://127.0.0.1:${LOCAL_PORT}`));
}

function main() {
  try { cfg = JSON.parse(fs.readFileSync(file("config.json"), "utf8").replace(/^\uFEFF/, "")); } catch { console.error("config.json topilmadi yoki buzilgan — ERP'dan o'rnatish faylini qayta yuklab oling"); process.exit(1); }
  cfg.erp = String(cfg.erp).replace(/\/+$/, "");
  // Kalit va tasvir ochiq tarmoqdan o'tmasin (lokal sinovdan tashqari)
  if (!/^https:\/\//.test(cfg.erp) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(cfg.erp)) { console.error("ERP manzili https:// bo'lishi kerak"); process.exit(1); }
  ffmpeg = cfg.ffmpeg || "ffmpeg";
  process.on("unhandledRejection", (e) => log("xato", e?.message ?? e));
  for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => { for (const s of [...live.values()]) s.stop(); process.exit(0); });
  // Nazoratchi to'xtatilsa (vazifa o'chirilsa) ishchi yetim qolib ketmasin
  process.on("disconnect", () => { for (const s of [...live.values()]) s.stop(); process.exit(0); });
  log(`Insof Kamera ${VERSION}`);
  try { loadState(); } catch { log("Saqlangan qurilmalar ro'yxatini ochib bo'lmadi — qurilmani sozlash sahifasida qayta ulang"); }
  localServer();
  void checkLoop(); void commandLoop(); void shotLoop();
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(SELF)) { if (process.argv.includes("--ish")) main(); else supervise(); }
