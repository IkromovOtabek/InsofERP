import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import http from "node:http";
import { BRANDS, deviceFrom, relayStreams, verifyRelay } from "../../src/kamera/insof-kamera.mjs";

async function recorder(t, reply) {
  const calls = [];
  t.mock.method(http, "request", (url, options, respond) => {
    const req = new EventEmitter();
    req.setTimeout = () => {};
    req.end = (body) => {
      calls.push({ path: url.pathname, body });
      const output = reply(url.pathname, body);
      const res = Readable.from([Buffer.from(typeof output === "string" ? output : "")]);
      res.statusCode = typeof output === "number" ? output : output ? 200 : 404;
      res.headers = {};
      respond(res);
    };
    return req;
  });
  return { calls, dev: { host: "127.0.0.1", port: 80, user: "view", pass: "test", media: 0 } };
}

test("Media1 ishlasa Media2 so'ralmaydi", async (t) => {
  const { dev, calls } = await recorder(t, (path, body) => {
    if (body.includes("GetCapabilities")) return "<Media><XAddr>http://test/old</XAddr></Media>";
    if (path === "/old") return body.includes("GetProfiles")
      ? '<Profiles token="main"><SourceToken>one</SourceToken></Profiles>'
      : "<Uri>rtsp://test/one</Uri>";
  });
  assert.equal((await BRANDS.onvif.channels(dev)).length, 1);
  assert.equal(dev.uris[1].sub, "rtsp://test/one");
  assert.equal(calls.length, 3);
});

test("Media2 xizmat manzili, kanal guruhlari, asosiy va kichik oqimlar", async (t) => {
  const profile = (token, src, width) => `<tr2:Profiles token="${token}"><tr2:Configurations>
    <tr2:VideoSource><tt:SourceToken>${src}</tt:SourceToken></tr2:VideoSource>
    <tr2:VideoEncoder><tt:Resolution><tt:Width>${width}</tt:Width></tt:Resolution></tr2:VideoEncoder>
    </tr2:Configurations></tr2:Profiles>`;
  const { dev, calls } = await recorder(t, (path, body) => {
    if (body.includes("GetServices")) return '<tds:Service><tds:Namespace>http://www.onvif.org/ver20/media/wsdl</tds:Namespace><tds:XAddr>http://localhost/new</tds:XAddr></tds:Service>';
    if (path !== "/new") return;
    if (body.includes("GetProfiles")) return profile("low", "a", 320) + profile("high", "a", 1920) + profile("two", "b", 640);
    const id = body.match(/<ProfileToken>(.*?)<\/ProfileToken>/)?.[1];
    return `<tr2:Uri>rtsp://test:554/${id}?a=1&amp;b=2</tr2:Uri>`;
  });
  assert.equal((await BRANDS.onvif.channels(dev)).length, 2);
  assert.match(BRANDS.onvif.rtsp(dev, 1, true), /127\.0\.0\.1:554\/high\?a=1&b=2$/);
  assert.match(dev.uris[1].sub, /low/);
  assert.match(dev.uris[2].main, /two/);
  assert.ok(calls.at(-1).body.includes("<Protocol>RTSP</Protocol>"));
});

test("Parol rad qilinsa boshqa servislar so'ralmaydi", async (t) => {
  const { dev, calls } = await recorder(t, () => "<Fault>NotAuthorized</Fault>");
  await assert.rejects(BRANDS.onvif.channels(dev), { auth: true });
  assert.equal(calls.length, 1);
});

const media2 = (path, body) => {
  if (body.includes("GetServices")) return "<Service><Namespace>http://www.onvif.org/ver20/media/wsdl</Namespace><XAddr>http://test/new</XAddr></Service>";
  if (path === "/new") return body.includes("GetProfiles") ? '<Profiles token="x"><SourceToken>z</SourceToken></Profiles>' : "<Uri>rtsp://test/z</Uri>";
};

test("Oldin ulangan registrator Media1 vaqtincha javob bermasa Media2 ga o'tmaydi", async (t) => {
  const { dev, calls } = await recorder(t, media2);
  delete dev.media; // 1.2 da saqlangan qurilma
  assert.deepEqual(await BRANDS.onvif.channels(dev), []);
  assert.ok(!calls.some((c) => c.body.includes("GetServices")));
});

test("Media2 bilan ulangan qurilma keyin ham faqat Media2 dan o'qiladi", async (t) => {
  const { dev, calls } = await recorder(t, media2);
  assert.equal((await BRANDS.onvif.channels(dev)).length, 1);
  assert.equal(dev.media, 2);
  calls.length = 0;
  await BRANDS.onvif.channels(dev);
  assert.ok(!calls.some((c) => c.body.includes("GetCapabilities")));
});

test("Model so'roviga 403 — parol xatosi emas, kanallarga 403 — xato", async (t) => {
  const { dev } = await recorder(t, (path, body) => body.includes("GetSystemDateAndTime") ? "<GetSystemDateAndTimeResponse/>" : 403);
  assert.equal(await BRANDS.onvif.probe(dev), "ONVIF qurilma");
  await assert.rejects(BRANDS.onvif.channels(dev), { auth: true });
});

test("go2rtc faqat oqim nomi va ulanish holatini qaytaradi", async () => {
  const dev = deviceFrom({ stream: "bru_1", url: "rtsp://other" });
  assert.equal(dev.url, "rtsp://127.0.0.1:8554/bru_1");
  const data = await relayStreams([dev], async (url) => {
    assert.equal(url, "http://127.0.0.1:1984/api/streams");
    return { status: 200, body: Buffer.from(JSON.stringify({ bru_1: { producers: [{ url: "rtsp://user:secret@cam" }] }, gate: {}, "../bad": {} })) };
  });
  assert.deepEqual(data, { streams: [{ name: "bru_1", connected: true }, { name: "gate", connected: false }], skipped: 1 });
  assert.ok(deviceFrom({ stream: "../bad" }).error);
  assert.ok((await relayStreams([], async () => ({ status: 401 }))).error);
});

test("go2rtc ro'yxatida bo'lmagan yoki kadr bermagan oqim rad etiladi", async () => {
  const dev = deviceFrom({ stream: "gate" });
  const list = async () => ({ streams: [{ name: "gate" }] });
  const jpeg = async () => Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  assert.match(await verifyRelay(dev, async () => ({ streams: [] }), jpeg), /topilmadi/);
  assert.match(await verifyRelay(dev, list, async () => Buffer.alloc(0)), /Tasvir kelmadi/);
  assert.match(await verifyRelay(dev, list, async () => { throw new Error("ffmpeg"); }), /Tasvir kelmadi/);
  assert.equal(await verifyRelay(dev, list, jpeg), null);
});
