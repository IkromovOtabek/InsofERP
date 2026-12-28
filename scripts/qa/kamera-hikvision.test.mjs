/**
 * QA — «Insof Kamera» 1.4: Hikvision (NVR va yakka kamera) bilan ishlash. Dastur haqiqiy jarayon sifatida ishlaydi, registrator va ERP — sun'iy.
 *   node --test scripts/qa/kamera-hikvision.test.mjs        (tanlab: --test-name-pattern="SSRF")
 */
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import path from "node:path";
import { BRANDS, digestHeader, outside, parseSadp, tag, tags } from "../../src/kamera/insof-kamera.mjs";
import { fakeErp, PASS, probe, seal, sleep, startAgent, startNvr, until } from "./kamera-lib.mjs";

const SECRETS = Object.values(PASS).flatMap((p) => [p, encodeURIComponent(p)]);
const leaks = (text) => SECRETS.filter((p) => text.includes(p));

describe("Sof funksiyalar", () => {
  const dev = { host: "10.0.0.5", user: "admin", pass: "x", rtspPort: 554 };
  test("RTSP manzili: 101, 102, 201, 202, 1001", () => {
    const url = (ch, main) => BRANDS.hikvision.rtsp(dev, ch, main).split("/Streaming/Channels/")[1];
    assert.deepEqual([url(1, true), url(1, false), url(2, true), url(2, false), url(10, true)], ["101", "102", "201", "202", "1001"]);
  });
  test("Maxsus belgili parol manzilni buzmaydi va o'zgarmay qaytadi", () => {
    for (const pass of [PASS.maxsus, "a/b@c", "100%25", "p#?&=", "ў қ ғ ҳ"]) {
      const u = new URL(BRANDS.hikvision.rtsp({ ...dev, pass, rtspPort: 10554 }, 1, true));
      assert.equal(u.hostname, "10.0.0.5");
      assert.equal(u.port, "10554");
      assert.equal(u.pathname, "/Streaming/Channels/101");
      assert.equal(decodeURIComponent(u.password), pass);
    }
  });
  test("Digest: RFC 2617 namunasi va UTF-8 parol", () => {
    const h = digestHeader('Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"', "GET", "/dir/index.html", "Mufasa", "Circle Of Life", "0a4f113b");
    assert.match(h, /response="6629fae49393a05397450978507c4ef1"/);
    const md5 = (s) => createHash("md5").update(s, "utf8").digest("hex");
    const x = digestHeader('Digest realm="r", nonce="n"', "GET", "/u", "a", PASS.maxsus);
    assert.ok(x.includes(`response="${md5(`${md5(`a:r:${PASS.maxsus}`)}:n:${md5("GET:/u")}`)}"`));
  });
  test("SADP javobi: manzil, port, model; begona paket — null", () => {
    const x = parseSadp(Buffer.from('<?xml version="1.0"?><ProbeMatch><DeviceDescription>DS-2CD1021-I</DeviceDescription><DeviceSN>DS-2CD1021-I20180101AAWR1</DeviceSN><CommandPort>8000</CommandPort><HttpPort>8080</HttpPort><IPv4Address>10.0.0.64</IPv4Address></ProbeMatch>'), "10.0.0.99");
    assert.deepEqual({ host: x.host, port: x.port, kind: x.kind, model: x.model }, { host: "10.0.0.64", port: 8080, kind: "hikvision", model: "DS-2CD1021-I" });
    assert.equal(parseSadp(Buffer.from("<Probe><Types>inquiry</Types></Probe>"), "10.0.0.99"), null);
  });
  test("Boshqa tarmoqdagi qurilma ajratiladi", () => {
    const card = (address, netmask = "255.255.255.0") => ({ address, netmask });
    assert.equal(outside("192.168.0.106", [card("192.168.1.7")]), true);
    assert.equal(outside("192.168.1.2", [card("192.168.1.7")]), false);
    assert.equal(outside("192.168.0.106", [card("192.168.1.7"), card("192.168.0.250")]), false);
    assert.equal(outside("192.168.0.106", [card("192.168.1.7", "255.255.254.0")]), false);
    assert.equal(outside("192.168.0.106", []), false);
  });
  test("XML: 512 KB va yopilmagan teglar 200 ms dan tez", () => {
    for (const [what, xml] of [
      ["yopilmagan teg", "<Channel>".repeat(60_000)], ["ichma-ich nomlar", "<a:Channel ".repeat(50_000)],
      ["bo'shliq", `<Channel${" ".repeat(520_000)}`], ["bitta uzun qiymat", `<Channel>${"x".repeat(600_000)}`],
    ]) {
      const t = performance.now();
      tags(xml, "Channel"); tag(xml, "Channel"); tag(xml, "id");
      const ms = performance.now() - t;
      assert.ok(ms < 200, `${what}: ${Math.round(ms)} ms`);
    }
  });
  test("XML: nomfazo, atribut, belgilar va tartib saqlanadi", () => {
    const xml = '<l:List><l:Ch id="1"><name>BRU &amp; yuk</name></l:Ch><l:ChX>yo\'q</l:ChX><Ch>\n 2 </Ch></l:List>';
    assert.deepEqual(tags(xml, "Ch").map((x) => tag(x.text, "name") ?? x.text.trim()), ["BRU & yuk", "2"]);
    assert.match(tags(xml, "Ch")[0].attr, /id="1"/);
  });
});

/** Bitta dastur va bitta qurilma bilan ishlaydigan to'plam */
function rig(mode, opt = {}) {
  const r = {};
  before(async () => {
    [r.nvr, r.erp] = await Promise.all([startNvr(mode), fakeErp()]);
    r.agent = await startAgent({ erp: r.erp.url, key: "ik_sinov", ...opt });
    await until(() => r.erp.reports.length);
  });
  after(async () => { await r.agent?.stop(); r.agent?.clean(); r.erp?.close(); r.nvr?.stop(); });
  /** Ustadagi «Tekshirish» */
  r.check = async (user, { bind, secret, plain, ...over } = {}) => {
    const key = r.erp.publicKey();
    assert.ok(key, "Dastur `holat` da publicKey yubormadi");
    const d = { host: r.nvr.host, port: r.nvr.port, https: false, rtspPort: r.nvr.rtspPort, kind: "auto", at: Date.now(), ...over };
    return r.erp.call("tekshir", { ...d, secret: secret ?? await seal(key, plain ?? { user, pass: PASS[user] ?? "notogri" }, d, bind) });
  };
  return r;
}

describe("Registrator (NVR)", () => {
  const r = rig("nvr10");
  let id;
  test("Tekshirish: model, seriya, kanallar va imkoniyatlar", async () => {
    const a = await r.check("sinov");
    assert.ok(a.ok, a.error);
    const d = a.ok, ch = (n) => d.channels.find((c) => c.ch === n);
    assert.equal(d.type, "nvr"); assert.equal(d.model, "DS-7732NI-SINOV"); assert.match(d.brand, /hikvision/i);
    assert.match(d.serial, /^DS-7732NI-SINOV/);
    assert.deepEqual(d.channels.map((c) => c.ch).sort((x, y) => x - y), [1, 2, 3, 10]);
    assert.equal(ch(2).name, "BRU & yuklash");
    assert.equal(ch(3).online, false);
    assert.deepEqual([ch(1).main.width, ch(1).main.height, ch(1).sub.width], [640, 360, 320]);
    assert.match(ch(1).main.codec, /264/); assert.match(ch(2).main.codec, /265/);
    assert.deepEqual([ch(1).ptz, !!ch(2).ptz], [true, false]);
    assert.deepEqual([ch(1).audio, !!ch(2).audio], [true, false]);
    const jpeg = Buffer.from(ch(1).shot ?? "", "base64");
    assert.ok(jpeg[0] === 0xff && jpeg[1] === 0xd8, "1-kanal namunasi JPEG emas");
    assert.equal(await r.nvr.get("xato"), "0");
    const q = await r.erp.call("qosh", { token: d.token, name: "Sinov registrator", channels: [{ ch: 1 }, { ch: 2 }, { ch: 10 }] });
    assert.ok(q.ok, q.error);
    assert.equal(q.ok.count, 3);
    id = q.ok.id;
  });
  test("Holat: faqat tanlangan kanallar, seriya, yozuv tasdig'i", async () => {
    const last = () => r.erp.reports.findLast((x) => x.recorders.length);
    await until(() => last()?.cameras.some((c) => c.ref === `${id}:1` && c.recording !== undefined && c.recording !== null), 10_000);
    const rep = last(), cam = (n) => rep.cameras.find((c) => c.ref === `${id}:${n}`);
    assert.equal(rep.version, "1.4.0");
    assert.deepEqual(rep.cameras.map((c) => c.ref).sort(), [`${id}:1`, `${id}:10`, `${id}:2`]);
    assert.equal(rep.recorders[0].type, "nvr"); assert.match(rep.recorders[0].serial, /^DS-7732NI/);
    assert.equal(cam(1).info.ptz, true); assert.equal(cam(1).recording, true);
    assert.notEqual(cam(2).recording, true, "3 soat oldin to'xtagan yozuv «yozyapti» deb ko'rsatildi");
  });
  test("Takroriy qurilma: aniqlanadi va ikkinchi nusxa paydo bo'lmaydi", async () => {
    const a = await r.check("sinov");
    assert.equal(a.ok?.duplicate, "Sinov registrator", a.error);
    const q = await r.erp.call("qosh", { token: a.ok.token, name: "Ikkinchi", channels: [{ ch: 1 }] });
    if (q.error) assert.equal(q.code, "duplicate", q.error);
    await sleep(500);
    assert.equal(r.erp.reports.at(-1).recorders.length, 1);
  });
  test("Begona yoki eskirgan token — expired", async () => assert.equal((await r.erp.call("qosh", { token: "yoq", name: "x", channels: [{ ch: 1 }] })).code, "expired"));
  test("Yozuvlar: soat farqi tuzatiladi, bo'laklar birlashadi, sahifalab o'qiladi", async () => {
    const real = JSON.parse(await r.nvr.get("segment?ch=1")), to = Date.now(), from = to - 23.5 * 3_600_000;
    const a = await r.erp.call("yozuvlar", { ref: `${id}:1`, from, to });
    assert.ok(a.ok, a.error);
    const clip = (l) => l.filter((s) => s.to > from && s.from < to).map((s) => ({ from: Math.max(s.from, from), to: Math.min(s.to, to) }));
    const got = clip(a.ok), want = clip(real);
    assert.equal(got.length, want.length);
    got.forEach((s, i) => assert.ok(Math.abs(s.from - want[i].from) < 5_000 && Math.abs(s.to - want[i].to) < 10_000, `${i}: ${JSON.stringify([s, want[i]])}`));
    assert.ok(Number(await r.nvr.get("qidiruv")) >= 5, "sahifalanmagan");
  });
  test("Yozuvlar: 24 soatdan uzun oraliq rad", async () => assert.ok((await r.erp.call("yozuvlar", { ref: `${id}:1`, from: Date.now() - 25 * 3_600_000, to: Date.now() })).error));
  test("PTZ: buyruq bir marta bajariladi, 1,5 soniyadan keyin o'zi to'xtaydi", async () => {
    const a = await r.erp.call("ptz", { ref: `${id}:1`, pan: 50, tilt: -30, zoom: 0 }, { again: 3 });
    assert.equal(a.ok, true, a.error);
    await sleep(3_000);
    const l = JSON.parse(await r.nvr.get("ptz"));
    assert.deepEqual(l.map(({ ch, pan, tilt, zoom }) => [ch, pan, tilt, zoom]), [[1, 50, -30, 0], [1, 0, 0, 0]]);
    const ms = l[1].at - l[0].at;
    assert.ok(ms > 1_200 && ms < 2_500, `${ms} ms`);
  });
  test("PTZ yo'q kamera — unsupported", async () => assert.equal((await r.erp.call("ptz", { ref: `${id}:2`, pan: 10, tilt: 0, zoom: 0 })).code, "unsupported"));
  const live = async (s, n = 3) => {
    const sid = r.erp.watch(s);
    await until(() => r.erp.errors.has(sid) || (r.erp.fragments.get(sid)?.length ?? 0) >= n, 15_000);
    const l = r.erp.fragments.get(sid) ?? [];
    r.erp.leave(sid);
    assert.ok(l.length >= n, `oqim kelmadi: ${r.erp.errors.get(sid) ?? "javob yo'q"}`);
    return { codec: l[0].codec, kinds: l.map((x) => x.kind), ...probe(Buffer.concat(l.map((x) => x.data))) };
  };
  test("Jonli: ovozsiz va ovozli kodek satri", async () => {
    const mute = await live({ ref: `${id}:1` });
    assert.match(mute.codec, /^avc1\.[0-9A-F]{6}$/); assert.equal(mute.audio, null); assert.equal(mute.video.width, 320);
    assert.deepEqual(mute.kinds.slice(0, 2), ["bosh", "kalit"]);
    const loud = await live({ ref: `${id}:1`, main: true, audio: true });
    assert.match(loud.codec, /^avc1\.[0-9A-F]{6},mp4a\.40\.2$/); assert.equal(loud.audio?.codec, "aac"); assert.equal(loud.video.width, 640);
  });
  test("Jonli: ovozi yo'q kamerada ovoz so'ralsa ham tasvir keladi", async () => {
    const x = await live({ ref: `${id}:10`, main: true, audio: true });
    assert.match(x.codec, /^avc1/); assert.equal(x.video.width, 640);
    assert.equal(x.codec.includes("mp4a"), !!x.audio, "kodek satri oqimga mos emas");
  });
  test("Jonli: H.265 — hvc1, h264 so'ralsa — o'girib beradi", async () => {
    assert.match((await live({ ref: `${id}:2` })).codec, /^hvc1\./);
    const x = await live({ ref: `${id}:2`, h264: true });
    assert.match(x.codec, /^avc1\./); assert.equal(x.video.codec, "h264");
  });
  test("Arxiv: so'ralgan vaqt registrator soatida boradi", async () => {
    const from = Date.now() - 30 * 60_000;
    await live({ ref: `${id}:1`, main: true, from, to: from + 60_000 });
    const wall = new Date(from + (5 * 60 + 7) * 60_000).toISOString().slice(0, 19).replace(/[-:]/g, "");
    const got = await r.nvr.get("yozuv"), ms = (s) => Date.parse(s.replace(/(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z?/, "$1-$2-$3T$4:$5:$6Z"));
    assert.ok(Math.abs(ms(got) - ms(wall)) <= 2_000, `${got} ≠ ${wall}`);
  });
  test("Ko'ruvchi ketgach registratorda oqim qolmaydi", async () => {
    assert.equal(await until(async () => (await r.nvr.get("sessiya")) === "0", 5_000), true);
    assert.equal(r.agent.children(), 0);
  });
  test("Qurilma o'chgan — offline, qaytgach yana ishlaydi", async () => {
    await r.nvr.get("uz");
    assert.equal((await r.check("sinov")).code, "offline");
    await r.nvr.get("tikla");
    assert.ok((await r.check("sinov")).ok);
  });
  test("O'chirish: qurilma ro'yxatdan ketadi", async () => {
    assert.equal((await r.erp.call("ochir", { id })).ok, true);
    assert.equal(await until(() => r.erp.reports.at(-1).recorders.length === 0, 5_000), true);
  });
  test("Parol va shifr hech qayerda ochiq emas, kalit fayli 0600", async () => {
    assert.deepEqual(leaks(r.agent.journal()), []);
    assert.deepEqual(leaks(JSON.stringify(r.erp.reports) + r.erp.results.join("")), []);
    for (const f of r.agent.files()) assert.deepEqual(leaks(f.text), [], f.name);
    assert.ok(!r.agent.files().some((f) => /PRIVATE KEY/.test(f.text)), "xususiy kalit ochiq saqlangan");
    assert.equal(statSync(path.join(r.agent.dir, "rsa.enc")).mode & 0o777, 0o600);
  });
});

describe("Yakka kamera va hisoblar", () => {
  const r = rig("kamera");
  test("Eski DS-2CD1021-I: InputProxy va PTZ yo'q — bitta kanal bilan ulanadi", async () => {
    const a = await r.check("sinov");
    assert.ok(a.ok, a.error);
    assert.equal(a.ok.type, "camera"); assert.equal(a.ok.model, "DS-2CD1021-I"); assert.equal(a.ok.channels.length, 1);
    assert.ok(!a.ok.channels[0].ptz); assert.ok(a.ok.channels[0].shot);
  });
  test("Maxsus belgili parol: Digest, surat va RTSP", async () => {
    const a = await r.check("maxsus");
    assert.ok(a.ok, a.error);
    const q = await r.erp.call("qosh", { token: a.ok.token, name: "Yakka", channels: [{ ch: 1 }] });
    assert.ok(q.ok, q.error);
    const sid = r.erp.watch({ ref: `${q.ok.id}:1`, main: true });
    assert.ok(await until(() => (r.erp.fragments.get(sid)?.length ?? 0) > 1, 15_000), r.erp.errors.get(sid) ?? "oqim kelmadi");
    r.erp.leave(sid);
    assert.equal(await r.nvr.get("xato"), "0");
    assert.ok((await r.erp.call("yozuvlar", { ref: `${q.ok.id}:1`, from: Date.now() - 3_600_000, to: Date.now() })).error, "arxivsiz kamera yozuv qaytardi");
  });
  test("Faqat ko'rish hisobi: adminAccesses 403 — parol xatosi emas", async () => {
    const a = await r.check("korish");
    assert.ok(a.ok, a.error); assert.equal(a.ok.channels.length, 1);
  });
  test("RTSP havola bilan ulash", async () => {
    const url = (host) => `rtsp://sinov:${PASS.sinov}@${host}:${r.nvr.rtspPort}/Streaming/Channels/102`;
    const a = await r.check("", { kind: "rtsp", port: r.nvr.rtspPort, plain: { user: "", pass: "", url: url("127.0.0.1") } });
    assert.ok(a.ok, a.error); assert.equal(a.ok.channels.length, 1); assert.ok(a.ok.channels[0].shot);
    assert.ok((await r.check("", { kind: "rtsp", port: r.nvr.rtspPort, plain: { user: "", pass: "", url: url("10.255.255.1") } })).error, "boshqa hostli havola qabul qilindi");
  });
});

describe("Shifr (RSA-OAEP, manzilga bog'langan)", () => {
  const r = rig("kamera");
  test("Boshqa host, port, https, tur yoki vaqtga shifrlangan parol rad, qurilmaga so'rov ketmaydi", async () => {
    const n = await r.nvr.get("jami");
    for (const bind of [{ host: "10.0.0.7" }, { port: 81 }, { https: true }, { kind: "hikvision" }, { at: Date.now() - 1_000 }]) {
      const a = await r.check("sinov", { bind });
      assert.ok(a.error, `${JSON.stringify(bind)}: ${a.error ?? "qabul qilindi"}`);
    }
    assert.equal(await r.nvr.get("jami"), n);
  });
  test("Eskirgan va kelajakdagi `at` rad", async () => {
    for (const ms of [-6, 6]) assert.equal((await r.check("sinov", { at: Date.now() + ms * 60_000 })).code, "expired", `${ms} daqiqa`);
  });
  test("Bir xil secret ikkinchi marta — expired", async () => {
    const d = { host: r.nvr.host, port: r.nvr.port, https: false, kind: "auto", at: Date.now() };
    const secret = await seal(r.erp.publicKey(), { user: "sinov", pass: PASS.sinov }, d);
    assert.ok((await r.check("sinov", { at: d.at, secret })).ok);
    assert.equal((await r.check("sinov", { at: d.at, secret })).code, "expired");
  });
  test("Buzuq shifr — tushunarli umumiy xato", async () => {
    const texts = new Set();
    for (const secret of ["", "AAAA", Buffer.alloc(256, 7).toString("base64")]) {
      const a = await r.check("sinov", { secret });
      assert.ok(a.error); texts.add(a.error);
      assert.doesNotMatch(a.error, /oaep|openssl|ERR_|JSON/i);
    }
    assert.equal(texts.size, 1, "xato matni sababni oshkor qiladi");
  });
  test("Kalit qayta ishga tushganda o'zgarmaydi", async () => {
    const key = r.erp.publicKey();
    await r.agent.stop();
    const n = r.erp.reports.length;
    r.agent = await startAgent({ erp: r.erp.url, key: "ik_sinov", dir: r.agent.dir });
    assert.ok(await until(() => r.erp.reports.length > n, 10_000));
    assert.equal((await r.check("sinov")).ok?.model, "DS-2CD1021-I");
    assert.equal(r.erp.publicKey(), key);
  });
});

describe("Parol xatosi", () => {
  const r = rig("kamera");
  test("Noto'g'ri parol — auth, qulflangan hisob — locked, 3 xatodan keyin qurilmaga urinilmaydi", async () => {
    const n = async () => Number(await r.nvr.get("xato"));
    let was = await n();
    assert.equal((await r.check("yoq")).code, "auth");
    // Ikkinchi so'rov — qulf holatini bilish (userCheck); undan ko'pi registrator hisobini qulflatadi
    assert.ok(await n() - was <= 2, `${await n() - was} ta urinish`);
    was = await n();
    const l = await r.check("qulf");
    assert.equal(l.code, "locked", l.error); assert.match(l.error, /\d/, "qancha kutish aytilmagan");
    assert.ok(await n() - was <= 2);
    await r.check("yoq"); await r.check("yoq");
    const sent = await r.nvr.get("sorov"), a = await r.check("yoq");
    assert.equal(a.code, "locked", a.error);
    assert.equal(await r.nvr.get("sorov"), sent, "qurilmaga yana parol yuborildi");
  });
});

describe("HTTP Basic", () => {
  const r = rig("basic");
  test("Basic so'ragan qurilmaga parol ochiq yuborilmaydi", async () => {
    const a = await r.check("sinov");
    assert.ok(a.error, a.error ?? "parol ochiq yuborilib ulandi");
    assert.deepEqual(JSON.parse(await r.nvr.get("sorov")), []);
  });
});

describe("SSRF: faqat ichki tarmoq", () => {
  const r = rig("kamera", { loopback: false });
  test("Ommaviy, loopback, metadata, nomli va IPv6 manzillar rad", async () => {
    for (const host of ["127.0.0.1", "169.254.169.254", "8.8.8.8", "0.0.0.0", "224.0.0.1", "255.255.255.255", "172.32.0.1", "172.15.0.1", "192.169.0.1",
      "localhost", "kamera.local", "10.evil.com", "192.168.1.5.evil.com", "10.0.0.1@8.8.8.8", "::1", "[::1]", "::ffff:127.0.0.1", "fd00::1", "2130706433", "0x7f000001", "127.1", "10.1", "", " "]) {
      const t = Date.now(), a = await r.check("sinov", { host });
      assert.ok(a.error && a.code !== "offline", `${host}: ${a.error ?? "qabul qilindi"} (${a.code ?? "-"})`);
      assert.ok(Date.now() - t < 1_500, `${host}: ulanishga urindi (${Date.now() - t} ms)`);
    }
    for (const host of ["127.0.0.1", "8.8.8.8", "10.evil.com"]) {
      const a = await r.check("", { host, kind: "rtsp", port: r.nvr.rtspPort, plain: { user: "", pass: "", url: `rtsp://${host}:${r.nvr.rtspPort}/Streaming/Channels/101` } });
      assert.ok(a.error && a.code !== "offline", `rtsp ${host}: ${a.error}`);
    }
    assert.equal(await r.nvr.get("jami"), "0");
  });
  test("Sozlash sahifasi (8377) ham shu qoidada", async () => {
    const add = async (b) => (await fetch(`http://127.0.0.1:${r.agent.port}/qosh`, { method: "POST", headers: { "X-Insof": "1", "Content-Type": "application/json" }, body: JSON.stringify(b) })).json();
    for (const host of ["127.0.0.1", "169.254.169.254", "10.evil.com"]) assert.ok((await add({ host, port: r.nvr.port, user: "sinov", pass: "x" })).error, host);
    assert.ok((await add({ name: "x", url: `rtsp://127.0.0.1:${r.nvr.rtspPort}/Streaming/Channels/101` })).error);
    assert.equal(await r.nvr.get("jami"), "0");
  });
});
