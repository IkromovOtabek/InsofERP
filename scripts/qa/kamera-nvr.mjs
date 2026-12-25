/**
 * Sun'iy videoregistrator — «Insof Kamera» dasturini haqiqiy NVR'siz sinash uchun (faqat 127.0.0.1).
 * Hikvision ISAPI (Digest) + RTSP (TCP interleaved, Digest). 3 kanal: 1 — H.264, 2 — H.265, 3 — aloqasi yo'q.
 * Yozuv (tracks): soati ataylab 7 daqiqa oldinda, 2 kundan eski yozuv yo'q; oxirgi so'rov — /__yozuv.
 *   node scripts/qa/kamera-nvr.mjs [httpPort=18080] [rtspPort=18554]      login: sinov / parol: sinov12345
 */
import http from "node:http";
import net from "node:net";
import dgram from "node:dgram";
import { createHash, randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";

const HTTP = Number(process.argv[2]) || 18080, RTSP = Number(process.argv[3]) || 18554;
const USER = "sinov", PASS = "sinov12345", REALM = "sinov-nvr", NONCE = randomBytes(8).toString("hex");
const md5 = (s) => createHash("md5").update(s).digest("hex");
let badLogins = 0, lastPlayback = "";
/** Registratorning mahalliy soati (UTC+5, 7 daqiqa oldinda) */
const wall = () => new Date(Date.now() + (5 * 60 + 7) * 60_000);
function allowed(h, method) {
  if (!h) return false;
  const p = Object.fromEntries([...h.matchAll(/(\w+)="?([^",]+)"?/g)].map((m) => [m[1], m[2]]));
  const a1 = md5(`${USER}:${REALM}:${PASS}`), a2 = md5(`${method}:${p.uri}`);
  const ok = p.username === USER && p.response === (p.qop ? md5(`${a1}:${p.nonce}:${p.nc}:${p.cnonce}:${p.qop}:${a2}`) : md5(`${a1}:${p.nonce}:${a2}`));
  if (!ok) badLogins++;
  return ok;
}
const pattern = (n) => ["-re", "-f", "lavfi", "-i", `testsrc2=size=640x360:rate=15,hue=h=${n * 90}`];
const jpg = spawnSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=1920x1080", "-frames:v", "1", "-q:v", "2", "-f", "image2pipe", "-c:v", "mjpeg", "-"], { maxBuffer: 1e7 }).stdout;
const pages = {
  "/ISAPI/System/deviceInfo": `<DeviceInfo xmlns="http://www.hikvision.com/ver20/XMLSchema"><deviceName>NVR</deviceName><model>DS-7732NI-SINOV</model></DeviceInfo>`,
  "/ISAPI/Security/adminAccesses": `<AdminAccessProtocolList><AdminAccessProtocol><id>4</id><enabled>true</enabled><protocol>RTSP</protocol><portNo>${RTSP}</portNo></AdminAccessProtocol></AdminAccessProtocolList>`,
  "/ISAPI/ContentMgmt/InputProxy/channels": `<InputProxyChannelList>${["Darvoza", "BRU &amp; yuklash", "Sex"].map((n, i) => `<InputProxyChannel><id>${i + 1}</id><name>${n}</name></InputProxyChannel>`).join("")}</InputProxyChannelList>`,
  "/ISAPI/ContentMgmt/InputProxy/channels/status": `<InputProxyChannelStatusList>${[1, 2, 3].map((i) => `<InputProxyChannelStatus><id>${i}</id><online>${i < 3}</online></InputProxyChannelStatus>`).join("")}</InputProxyChannelStatusList>`,
};
http.createServer((q, s) => {
  if (q.url === "/__xato") return s.end(String(badLogins));
  if (q.url === "/__yozuv") return s.end(lastPlayback);
  pages["/ISAPI/System/time"] = `<Time><timeMode>manual</timeMode><localTime>${wall().toISOString().slice(0, 19)}+05:00</localTime></Time>`;
  const shot = /^\/ISAPI\/Streaming\/channels\/[12]01\/picture$/.test(q.url);
  if (!pages[q.url] && !shot) { s.writeHead(404); return s.end(); }
  if (!allowed(q.headers.authorization, q.method)) { s.writeHead(401, { "WWW-Authenticate": `Digest qop="auth", realm="${REALM}", nonce="${NONCE}"` }); return s.end(); }
  s.setHeader("Content-Type", shot ? "image/jpeg" : "application/xml"); s.end(shot ? jpg : pages[q.url]);
}).listen(HTTP, "127.0.0.1");

const sdp = (hevc) => `v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\ns=x\r\nc=IN IP4 0.0.0.0\r\nt=0 0\r\nm=video 0 RTP/AVP 96\r\na=rtpmap:96 ${hevc ? "H265" : "H264"}/90000\r\na=control:track1\r\n`;
net.createServer((c) => {
  let buf = "", ff, udp, ch = 1;
  const end = () => { ff?.kill("SIGKILL"); try { udp?.close(); } catch { /* yopilgan */ } };
  c.on("close", end); c.on("error", end);
  c.on("data", (d) => {
    if (d[0] === 0x24) return; // RTCP
    buf += d.toString("latin1");
    let i;
    while ((i = buf.indexOf("\r\n\r\n")) >= 0) {
      const lines = buf.slice(0, i).split("\r\n"); buf = buf.slice(i + 4);
      const [method, url] = lines[0].split(" ");
      const h = Object.fromEntries(lines.slice(1).map((l) => [l.slice(0, l.indexOf(":")).toLowerCase(), l.slice(l.indexOf(":") + 1).trim()]));
      const reply = (code, extra = "", body = "") => c.write(`RTSP/1.0 ${code}\r\nCSeq: ${h.cseq}\r\n${extra}${body ? `Content-Length: ${body.length}\r\n` : ""}\r\n${body}`);
      ch = Number(url.match(/(?:Channels|tracks)\/(\d)0\d/)?.[1]) || ch;
      if (method === "OPTIONS") reply("200 OK", "Public: OPTIONS, DESCRIBE, SETUP, PLAY, TEARDOWN\r\n");
      else if (!allowed(h.authorization, method)) reply("401 Unauthorized", `WWW-Authenticate: Digest realm="${REALM}", nonce="${NONCE}"\r\n`);
      else if (method === "DESCRIBE" && url.includes("/tracks/") && (lastPlayback = url.match(/starttime=(\w+)/)[1]) < new Date(wall().getTime() - 2 * 86_400_000).toISOString().replace(/[-:]/g, "")) reply("404 Not Found");
      else if (method === "DESCRIBE") reply("200 OK", "Content-Type: application/sdp\r\n", sdp(ch === 2));
      else if (method === "SETUP") reply("200 OK", "Session: 1\r\nTransport: RTP/AVP/TCP;unicast;interleaved=0-1\r\n");
      else if (method === "PLAY") {
        reply("200 OK", "Session: 1\r\n");
        udp = dgram.createSocket("udp4");
        udp.on("message", (m) => { const x = Buffer.alloc(4); x[0] = 0x24; x.writeUInt16BE(m.length, 2); if (!c.destroyed) c.write(Buffer.concat([x, m])); });
        udp.bind(0, "127.0.0.1", () => {
          const enc = ch === 2 ? ["-c:v", "libx265", "-preset", "ultrafast", "-x265-params", "keyint=30:min-keyint=30:bframes=0:repeat-headers=1:log-level=error"] : ["-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-g", "30", "-bsf:v", "dump_extra"];
          ff = spawn("ffmpeg", ["-loglevel", "error", ...pattern(ch), ...enc, "-pix_fmt", "yuv420p", "-b:v", "800k", "-f", "rtp", "-payload_type", "96", `rtp://127.0.0.1:${udp.address().port}?pkt_size=1200`], { stdio: ["ignore", "ignore", "inherit"] });
        });
      } else { reply("200 OK", "Session: 1\r\n"); if (method === "TEARDOWN") c.end(); }
    }
  });
}).listen(RTSP, "127.0.0.1", () => console.log(`Sun'iy NVR: http 127.0.0.1:${HTTP}, rtsp :${RTSP}`));
