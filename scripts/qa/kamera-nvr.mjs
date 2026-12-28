/**
 * Sun'iy videoregistrator / yakka IP kamera — «Insof Kamera» dasturini haqiqiy qurilmasiz sinash uchun (faqat 127.0.0.1).
 * Hikvision ISAPI (Digest) + RTSP (TCP interleaved, Digest). Video oldindan kodlangan qisqa bo'lakdan aylantiriladi — protsessor band bo'lmaydi.
 *   node scripts/qa/kamera-nvr.mjs [httpPort=18080] [rtspPort=18554] [rejim=nvr]      login: sinov / parol: sinov12345
 *
 * Rejimlar: `nvr` — 3 kanal: 1 — H.264 (ovoz, PTZ), 2 — H.265, 3 — aloqasi yo'q; `nvr10` — ustiga 10-kanal (oqimi 1001);
 *           `kamera` — yakka eski DS-2CD1021-I: InputProxy yo'q, PTZ va arxiv qo'llanmaydi;
 *           `basic` — xuddi shu kamera, lekin faqat HTTP Basic so'raydi (parol ochiq ketadi — dastur yubormasligi kerak).
 * Hisoblar (ACCOUNTS): sinov — to'liq; korish — faqat ko'rish (adminAccesses va PTZ 403); qulf — qulflangan (doim 401); maxsus — maxsus belgili parol.
 * Yozuv (tracks): soati ataylab 7 daqiqa oldinda, 2 kundan eski yozuv yo'q. 1- va 10-kanal hozir ham yozadi, 2-kanal 3 soat oldin to'xtagan.
 *
 * Boshqaruv (parolsiz GET): /__xato — rad etilgan login urinishlari; /__yozuv — oxirgi yozuv so'rovi; /__sessiya — faol RTSP oqimlar soni;
 *   /__ptz — PTZ buyruqlari; /__qidiruv — arxiv qidiruvi so'rovlari soni; /__segment?ch=1 — kutilgan yozuv oraliqlari (haqiqiy ms, birlashtirilgan);
 *   /__sorov — parol bilan kelgan so'rovlar («Digest GET /ISAPI/…»); /__jami — hamma HTTP so'rov va RTSP ulanishlar soni; /__uz va /__tikla — qurilmani tarmoqdan uzish va qaytarish; /__kanal?ch=1&online=0 — bitta kanalni uzish.
 */
import http from "node:http";
import net from "node:net";
import dgram from "node:dgram";
import os from "node:os";
import path from "node:path";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";

const HTTP = Number(process.argv[2]) || 18080, RTSP = Number(process.argv[3]) || 18554, MODE = process.argv[4] || "nvr";
if (!["nvr", "nvr10", "kamera", "basic"].includes(MODE)) { console.error(`Noma'lum rejim: ${MODE}`); process.exit(2); }
const BASIC = MODE === "basic", SOLO = BASIC || MODE === "kamera";
const ACCOUNTS = { sinov: "sinov12345", korish: "korish12345", qulf: "qulf12345", maxsus: "p@ss:/#?%&+ ы" };
const REALM = SOLO ? "DS-2CD1021-I" : "sinov-nvr", NONCE = randomBytes(8).toString("hex");
const MODEL = SOLO ? "DS-2CD1021-I" : "DS-7732NI-SINOV", SERIAL = SOLO ? "DS-2CD1021-I20180101AAWRC00000001" : "DS-7732NI-SINOV0120200101CCRRD00000002WCVU";
const MIN = 60_000, DAY = 86_400_000;
const md5 = (s) => createHash("md5").update(s).digest("hex");

const channels = SOLO
  ? [{ ch: 1, name: "Camera 01", online: true, main: "H.264", audio: false, ptz: false }]
  : [
    { ch: 1, name: "Darvoza", online: true, main: "H.264", audio: true, ptz: true, rec: 0 },
    { ch: 2, name: "BRU &amp; yuklash", online: true, main: "H.265", audio: false, ptz: false, rec: 180 * MIN },
    { ch: 3, name: "Sex", online: false, main: "H.264", audio: false, ptz: false },
    ...(MODE === "nvr10" ? [{ ch: 10, name: "Ombor", online: true, main: "H.264", audio: false, ptz: true, rec: 0 }] : []),
  ];
const chan = (n) => channels.find((c) => c.ch === n);

let badLogins = 0, lastPlayback = "", down = false, searches = 0, total = 0;
const ptz = [], asked = [], sessions = new Set(), sockets = new Set();

/** Registratorning mahalliy soati (UTC+5, 7 daqiqa oldinda) */
const SHIFT = (5 * 60 + 7) * MIN;
const wall = () => new Date(Date.now() + SHIFT);
const iso = (ms) => new Date(ms).toISOString().slice(0, 19) + "Z";

/** Yozuv bo'laklari (haqiqiy ms): har soatda ikkita tutash bo'lak va 11 daqiqa uzilish; `rec` — oxirgi yozuvdan beri o'tgan vaqt */
const T0 = Math.floor(Date.now() / 1000) * 1000;
function segments(ch) {
  const c = chan(ch), out = [];
  if (c?.rec === undefined) return out;
  for (let k = 47; k >= 0; k--) {
    const b = T0 - k * 60 * MIN, live = k === 0;
    out.push([b - 50 * MIN, b - 20 * MIN], [b - 20 * MIN, live ? Math.floor(Date.now() / 1000) * 1000 : b - MIN]);
  }
  return out.filter(([, to]) => to <= Date.now() - c.rec);
}
const merged = (ch) => segments(ch).reduce((l, [from, to]) => { const p = l.at(-1); if (p && from <= p.to) p.to = to; else l.push({ from, to }); return l; }, []);

const userOf = (h) => h?.match(/username="([^"]*)"/)?.[1] ?? "";
function allowed(h, method) {
  if (!h) return false;
  if (BASIC && /^Basic /.test(h)) return Buffer.from(h.slice(6), "base64").toString("utf8") === `sinov:${ACCOUNTS.sinov}`;
  const p = Object.fromEntries([...h.matchAll(/(\w+)=(?:"([^"]*)"|([^\s,]+))/g)].map((m) => [m[1], m[2] ?? m[3]]));
  const pass = Object.hasOwn(ACCOUNTS, p.username ?? "") ? ACCOUNTS[p.username] : null;
  const a1 = md5(`${p.username}:${REALM}:${pass}`), a2 = md5(`${method}:${p.uri}`);
  const ok = pass !== null && p.username !== "qulf" && p.nonce === NONCE
    && p.response === (p.qop ? md5(`${a1}:${p.nonce}:${p.nc}:${p.cnonce}:${p.qop}:${a2}`) : md5(`${a1}:${p.nonce}:${a2}`));
  if (!ok) badLogins++;
  return ok;
}

/* ── Video namunalari ── */
const dir = mkdtempSync(path.join(os.tmpdir(), "insof-nvr-"));
const cleanup = () => { for (const s of sessions) s.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); };
process.on("exit", cleanup);
for (const s of ["SIGINT", "SIGTERM"]) process.on(s, () => process.exit(0));
const ffmpeg = (args) => new Promise((ok, fail) => {
  const p = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args], { stdio: ["ignore", "ignore", "inherit"] });
  p.on("error", fail);
  p.on("exit", (c) => (c === 0 ? ok() : fail(new Error(`ffmpeg: ${c}`))));
});
const hevc = (c) => c.main === "H.265";
const size = (sub) => (sub ? "320x180" : "640x360");
const clip = (c, sub) => path.join(dir, `${c.ch}-${sub ? 2 : 1}.mkv`);
const makeClip = (c, sub) => ffmpeg([
  "-f", "lavfi", "-i", `testsrc2=size=${size(sub)}:rate=15,hue=h=${c.ch * 90}`,
  ...(c.audio ? ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=8000", "-c:a", "pcm_alaw"] : []),
  ...(hevc(c) ? ["-c:v", "libx265", "-preset", "ultrafast", "-x265-params", "keyint=30:min-keyint=30:scenecut=0:bframes=0:repeat-headers=1:log-level=error"]
    : ["-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-g", "30", "-keyint_min", "30", "-sc_threshold", "0"]),
  "-pix_fmt", "yuv420p", "-b:v", sub ? "200k" : "600k", "-t", "10", clip(c, sub),
]);
const picture = path.join(dir, "surat.jpg");
await Promise.all([
  ffmpeg(["-f", "lavfi", "-i", "testsrc2=size=1920x1080", "-frames:v", "1", "-q:v", "2", picture]),
  ...channels.filter((c) => c.online).flatMap((c) => [makeClip(c, false), makeClip(c, true)]),
]);
const jpg = readFileSync(picture);

/* ── ISAPI ── */
const xmlns = 'xmlns="http://www.hikvision.com/ver20/XMLSchema"';
const streamXml = (c, sub) => {
  const [w, h] = size(sub).split("x");
  return `<StreamingChannel version="2.0" ${xmlns}><id>${c.ch}0${sub ? 2 : 1}</id><channelName>${c.name}</channelName><enabled>true</enabled>
<Transport><rtspPortNo>${RTSP}</rtspPortNo></Transport>
<Video><enabled>true</enabled><videoInputChannelID>${c.ch}</videoInputChannelID><videoCodecType>${c.main}</videoCodecType><videoResolutionWidth>${w}</videoResolutionWidth><videoResolutionHeight>${h}</videoResolutionHeight><maxFrameRate>1500</maxFrameRate></Video>
<Audio><enabled>${c.audio}</enabled><audioInputChannelID>${c.ch}</audioInputChannelID><audioCompressionType>G.711alaw</audioCompressionType></Audio></StreamingChannel>`;
};
const statusXml = (code, text, sub) => `<ResponseStatus version="2.0" ${xmlns}><statusCode>${code}</statusCode><statusString>${text}</statusString><subStatusCode>${sub}</subStatusCode></ResponseStatus>`;
const NOT_SUPPORTED = [403, statusXml(4, "Invalid Operation", "notSupport")], LOW_PRIVILEGE = [403, statusXml(4, "Invalid Operation", "lowPrivilege")];
const userCheck = (ok, user) => `<userCheck version="2.0" ${xmlns}><statusValue>${ok ? 200 : 401}</statusValue><statusString>${ok ? "OK" : "Unauthorized"}</statusString><isDefaultPassword>false</isDefaultPassword>`
  + (ok ? "" : user === "qulf" ? "<lockStatus>locked</lockStatus><unlockTime>1742</unlockTime><retryLoginTime>0</retryLoginTime>" : "<lockStatus>unlock</lockStatus><unlockTime>0</unlockTime><retryLoginTime>4</retryLoginTime>") + "</userCheck>";
const val = (x, name) => x.match(new RegExp(`<(?:\\w+:)?${name}[^>]*>([^<]*)<`))?.[1].trim();

const PAGE = 10; // bitta javobdagi eng ko'p bo'lak — dastur sahifalab o'qishi kerak
function search(xml) {
  searches++;
  const track = val(xml, "trackID") ?? "", from = Date.parse(val(xml, "startTime")) - SHIFT, to = Date.parse(val(xml, "endTime")) - SHIFT;
  const pos = Number(val(xml, "searchResultPostion") ?? val(xml, "searchResultPosition") ?? 0), max = Math.min(PAGE, Number(val(xml, "maxResults")) || PAGE);
  if (!/^\d+01$/.test(track) || !(from < to)) return [400, statusXml(6, "Invalid XML Content", "badParameters")];
  const all = segments(Number(track.slice(0, -2))).filter(([a, b]) => b > from && a < to), page = all.slice(pos, pos + max);
  return [200, `<CMSearchResult version="2.0" ${xmlns}><searchID>${val(xml, "searchID") ?? ""}</searchID><responseStatus>true</responseStatus><responseStatusStrg>${!page.length ? "NO MATCHES" : pos + page.length < all.length ? "MORE" : "OK"}</responseStatusStrg><numOfMatches>${page.length}</numOfMatches><matchList>${page.map(([a, b]) =>
    `<searchMatchItem><sourceID>{00000000-0000-0000-0000-000000000000}</sourceID><trackID>${track}</trackID><timeSpan><startTime>${iso(a + SHIFT)}</startTime><endTime>${iso(b + SHIFT)}</endTime></timeSpan><mediaSegmentDescriptor><contentType>video</contentType><codecType>H.264-BP</codecType><playbackURI>rtsp://127.0.0.1/Streaming/tracks/${track}/?starttime=${iso(a + SHIFT).replace(/[-:]/g, "")}&amp;endtime=${iso(b + SHIFT).replace(/[-:]/g, "")}&amp;name=0000&amp;size=1000</playbackURI></mediaSegmentDescriptor></searchMatchItem>`).join("")}</matchList></CMSearchResult>`];
}

/** @returns {[number, string | Buffer] | null} */
function isapi(method, url, body, user) {
  const view = user === "korish";
  let m;
  if (url === "/ISAPI/System/deviceInfo") return [200, `<DeviceInfo version="2.0" ${xmlns}><deviceName>${SOLO ? "IP CAMERA" : "NVR"}</deviceName><deviceID>1</deviceID><model>${MODEL}</model><serialNumber>${SERIAL}</serialNumber><macAddress>00:00:5e:00:53:01</macAddress><firmwareVersion>V5.5.3</firmwareVersion><firmwareReleasedDate>build 180101</firmwareReleasedDate><deviceType>${SOLO ? "IPCamera" : "NVR"}</deviceType></DeviceInfo>`];
  if (url === "/ISAPI/Security/userCheck") return [200, userCheck(true, user)];
  if (url === "/ISAPI/Security/adminAccesses") return view ? LOW_PRIVILEGE : [200, `<AdminAccessProtocolList><AdminAccessProtocol><id>1</id><enabled>true</enabled><protocol>HTTP</protocol><portNo>${HTTP}</portNo></AdminAccessProtocol><AdminAccessProtocol><id>4</id><enabled>true</enabled><protocol>RTSP</protocol><portNo>${RTSP}</portNo></AdminAccessProtocol></AdminAccessProtocolList>`];
  if (url === "/ISAPI/System/time") return [200, `<Time><timeMode>manual</timeMode><localTime>${wall().toISOString().slice(0, 19)}+05:00</localTime></Time>`];
  if (url === "/ISAPI/System/Video/inputs/channels") return SOLO ? [200, `<VideoInputChannelList><VideoInputChannel><id>1</id><inputPort>1</inputPort><name>Camera 01</name></VideoInputChannel></VideoInputChannelList>`] : null;
  if (!SOLO && url === "/ISAPI/ContentMgmt/InputProxy/channels") return [200, `<InputProxyChannelList>${channels.map((c) => `<InputProxyChannel><id>${c.ch}</id><name>${c.name}</name></InputProxyChannel>`).join("")}</InputProxyChannelList>`];
  if (!SOLO && url === "/ISAPI/ContentMgmt/InputProxy/channels/status") return [200, `<InputProxyChannelStatusList>${channels.map((c) => `<InputProxyChannelStatus><id>${c.ch}</id><online>${c.online}</online></InputProxyChannelStatus>`).join("")}</InputProxyChannelStatusList>`];
  if (url === "/ISAPI/Streaming/channels") return [200, `<StreamingChannelList version="2.0" ${xmlns}>${channels.flatMap((c) => [streamXml(c, false), streamXml(c, true)]).join("")}</StreamingChannelList>`];
  if ((m = url.match(/^\/ISAPI\/Streaming\/channels\/(\d+)0([12])(\/picture)?$/))) {
    const c = chan(Number(m[1]));
    if (!c) return null;
    return !m[3] ? [200, streamXml(c, m[2] === "2")] : c.online ? [200, jpg] : [503, statusXml(3, "Device Error", "deviceError")];
  }
  if (url === "/ISAPI/PTZCtrl/channels") return SOLO ? NOT_SUPPORTED : [200, `<PTZChannelList>${channels.filter((c) => c.ptz).map((c) => `<PTZChannel><id>${c.ch}</id><enabled>true</enabled></PTZChannel>`).join("")}</PTZChannelList>`];
  if ((m = url.match(/^\/ISAPI\/PTZCtrl\/channels\/(\d+)\/(capabilities|continuous)$/))) {
    const c = chan(Number(m[1]));
    if (!c?.ptz) return NOT_SUPPORTED;
    if (m[2] === "capabilities") return [200, `<PTZChanelCap ${xmlns}><ContinuousPanTiltSpace><XRange><Min>-100</Min><Max>100</Max></XRange><YRange><Min>-100</Min><Max>100</Max></YRange></ContinuousPanTiltSpace><ContinuousZoomSpace><ZRange><Min>-100</Min><Max>100</Max></ZRange></ContinuousZoomSpace></PTZChanelCap>`];
    if (method !== "PUT") return [405, statusXml(4, "Invalid Operation", "methodNotAllowed")];
    if (view) return LOW_PRIVILEGE;
    ptz.push({ at: Date.now(), ch: c.ch, pan: Number(val(body, "pan") ?? 0), tilt: Number(val(body, "tilt") ?? 0), zoom: Number(val(body, "zoom") ?? 0) });
    return [200, statusXml(1, "OK", "ok")];
  }
  if (url === "/ISAPI/ContentMgmt/search") return SOLO ? NOT_SUPPORTED : method === "POST" ? search(body) : [405, ""];
  return null;
}

const control = {
  xato: () => String(badLogins), yozuv: () => lastPlayback, sessiya: () => String(sessions.size), ptz: () => JSON.stringify(ptz), qidiruv: () => String(searches),
  jami: () => String(total), sorov: () => JSON.stringify(asked), segment: (q) => JSON.stringify(merged(Number(q.get("ch")) || 1)),
  uz: () => { down = true; for (const s of sockets) s.destroy(); return "uzildi"; },
  tikla: () => { down = false; return "tiklandi"; },
  kanal: (q) => {
    const c = chan(Number(q.get("ch")));
    if (!c) return "yo'q";
    c.online = q.get("online") !== "0";
    if (!c.online) for (const s of sockets) if (s.ch === c.ch) s.destroy();
    return String(c.online);
  },
};
http.createServer(async (q, s) => {
  const u = new URL(q.url, "http://127.0.0.1"), own = u.pathname.match(/^\/__(\w+)$/)?.[1];
  if (own) { s.writeHead(control[own] ? 200 : 404); return s.end(control[own]?.(u.searchParams)); }
  total++;
  if (down) return q.socket.destroy();
  let body = "";
  try { for await (const c of q) body += c; } catch { return; }
  if (q.headers.authorization) asked.push(`${q.headers.authorization.split(" ")[0]} ${q.method} ${q.url}`);
  const user = userOf(q.headers.authorization), exists = isapiExists(u.pathname);
  if (!exists) { s.writeHead(404); return s.end(); }
  if (!allowed(q.headers.authorization, q.method)) {
    s.writeHead(401, { "WWW-Authenticate": BASIC ? `Basic realm="${REALM}"` : `Digest qop="auth", realm="${REALM}", nonce="${NONCE}"`, "Content-Type": "application/xml" });
    return s.end(q.headers.authorization ? userCheck(false, user) : "");
  }
  const r = isapi(q.method, u.pathname, body, user);
  if (!r) { s.writeHead(404); return s.end(); }
  s.writeHead(r[0], { "Content-Type": r[1] === jpg ? "image/jpeg" : "application/xml" });
  s.end(r[1]);
}).listen(HTTP, "127.0.0.1");
/** Yo'q manzil parol so'ramasdan 404 beradi (haqiqiy qurilma kabi — brendni aniqlash shunga tayanadi) */
function isapiExists(p) {
  if (SOLO && p.startsWith("/ISAPI/ContentMgmt/InputProxy")) return false;
  return /^\/ISAPI\/(System\/(deviceInfo|time|Video\/inputs\/channels)|Security\/(userCheck|adminAccesses)|ContentMgmt\/(search|InputProxy\/channels(\/status)?)|Streaming\/channels(\/\d+(\/picture)?)?|PTZCtrl\/channels(\/\d+\/(capabilities|continuous))?)$/.test(p);
}

/* ── RTSP ── */
const sdp = (c) => `v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=x\r\nc=IN IP4 0.0.0.0\r\nt=0 0\r\nm=video 0 RTP/AVP 96\r\na=rtpmap:96 ${hevc(c) ? "H265" : "H264"}/90000\r\na=control:track1\r\n`
  + (c.audio ? "m=audio 0 RTP/AVP 8\r\na=rtpmap:8 PCMA/8000\r\na=control:track2\r\n" : "");
net.createServer((c) => {
  total++;
  if (down) return c.destroy();
  sockets.add(c);
  let buf = Buffer.alloc(0), ff, ch = 1, sub = false, track = null;
  const udp = [], setup = new Map(); // track → interleaved kanal
  const end = () => { sockets.delete(c); if (ff) { sessions.delete(ff); ff.kill("SIGKILL"); } for (const u of udp.splice(0)) u.close(); };
  c.on("close", end); c.on("error", () => c.destroy());
  const play = async () => {
    const cam = chan(ch), outs = [];
    for (const [t, lane] of setup) {
      const u = dgram.createSocket("udp4");
      udp.push(u);
      u.on("message", (m) => { const x = Buffer.alloc(4); x[0] = 0x24; x[1] = lane; x.writeUInt16BE(m.length, 2); if (!c.destroyed) c.write(Buffer.concat([x, m])); });
      await new Promise((ok) => u.bind(0, "127.0.0.1", ok));
      outs.push(...(t === 1 ? ["-map", "0:v", "-c", "copy", "-bsf:v", `${hevc(cam) ? "hevc" : "h264"}_mp4toannexb`, "-payload_type", "96"] : ["-map", "0:a", "-c", "copy", "-payload_type", "8"]),
        ...(track ? ["-t", String(Math.max(1, (track.to - track.from) / 1000))] : []), "-f", "rtp", `rtp://127.0.0.1:${u.address().port}?pkt_size=1200`);
    }
    if (c.destroyed) return end();
    const p = ff = spawn("ffmpeg", ["-hide_banner", "-loglevel", "error", "-re", "-stream_loop", "-1", "-i", clip(cam, sub), ...outs], { stdio: ["ignore", "ignore", "inherit"] });
    sessions.add(p);
    p.on("exit", () => { sessions.delete(p); setTimeout(() => c.end(), 100); }); // yozuv oralig'i tugadi
  };
  c.on("data", (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      if (buf[0] === 0x24) { // RTCP
        if (buf.length < 4 || buf.length < 4 + buf.readUInt16BE(2)) return;
        buf = buf.subarray(4 + buf.readUInt16BE(2));
        continue;
      }
      const i = buf.indexOf("\r\n\r\n");
      if (i < 0) return;
      const lines = buf.toString("latin1", 0, i).split("\r\n"); buf = buf.subarray(i + 4);
      const [method, url] = lines[0].split(" ");
      const h = Object.fromEntries(lines.slice(1).map((l) => [l.slice(0, l.indexOf(":")).toLowerCase(), l.slice(l.indexOf(":") + 1).trim()]));
      const reply = (code, extra = "", body = "") => c.write(`RTSP/1.0 ${code}\r\nCSeq: ${h.cseq}\r\n${extra}${body ? `Content-Length: ${body.length}\r\n` : ""}\r\n${body}`);
      const at = url.match(/(?:Channels|tracks)\/(\d+)0(\d)/i);
      if (at) { ch = Number(at[1]); sub = at[2] === "2"; c.ch = ch; }
      if (method === "OPTIONS") reply("200 OK", "Public: OPTIONS, DESCRIBE, SETUP, PLAY, TEARDOWN\r\n");
      else if (!allowed(h.authorization, method)) reply("401 Unauthorized", `WWW-Authenticate: Digest realm="${REALM}", nonce="${NONCE}"\r\n`);
      else if (method === "DESCRIBE") {
        if (/\/tracks\//i.test(url)) {
          const t = (k) => { const x = url.match(new RegExp(`${k}=(\\d{4})(\\d\\d)(\\d\\d)T(\\d\\d)(\\d\\d)(\\d\\d)`, "i")); return x ? Date.UTC(x[1], x[2] - 1, x[3], x[4], x[5], x[6]) - SHIFT : NaN; };
          lastPlayback = url.match(/starttime=(\w+)/i)?.[1] ?? "";
          track = { from: t("starttime"), to: t("endtime") };
          if (SOLO || !(track.from >= Date.now() - 2 * DAY) || !(track.to > track.from)) { reply("404 Not Found"); continue; }
        }
        if (!chan(ch)?.online) reply("404 Not Found");
        else reply("200 OK", "Content-Type: application/sdp\r\n", sdp(chan(ch)));
      } else if (method === "SETUP") {
        const lane = Number(h.transport?.match(/interleaved=(\d+)/)?.[1] ?? 0);
        setup.set(/track2/.test(url) ? 2 : 1, lane);
        reply("200 OK", `Session: 1;timeout=60\r\nTransport: RTP/AVP/TCP;unicast;interleaved=${lane}-${lane + 1}\r\n`);
      } else if (method === "PLAY") { reply("200 OK", "Session: 1\r\n"); if (!ff) void play(); }
      else { reply("200 OK", "Session: 1\r\n"); if (method === "TEARDOWN") c.end(); }
    }
  });
}).listen(RTSP, "127.0.0.1", () => console.log(`Sun'iy ${SOLO ? "kamera" : "NVR"}: http 127.0.0.1:${HTTP}, rtsp :${RTSP}`));
