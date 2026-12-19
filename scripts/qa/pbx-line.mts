/** npm exec -- tsx scripts/qa/pbx-line.mts — bazasiz, faqat lokal Verto serveri bilan. */
import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket, { WebSocketServer } from "ws";
import { PbxLine } from "../../src/lib/pbx/line";
import { phoneRequest, ringWaitMs, type PhoneEvent } from "../../src/lib/pbx/signaling";

async function until(ok: () => boolean, timeout = 2000) {
  const deadline = Date.now() + timeout;
  while (!ok()) {
    assert.ok(Date.now() < deadline, "Kutilgan hodisa kelmadi");
    await sleep(10);
  }
}

assert.equal(ringWaitMs("a", "a", 0, 0), 0);
assert.equal(ringWaitMs("a", "b", 0, 9999), 1);
assert.equal(ringWaitMs("a", "b", 0, 10000), 0);
assert.equal(ringWaitMs(null, "b", 0, 0), 0);
assert.equal(phoneRequest.safeParse({ peer: crypto.randomUUID(), command: { action: "login", id: "abc" } }).success, false);

const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
await once(server, "listening");
const addr = server.address();
assert.ok(addr && typeof addr === "object");
const url = `ws://127.0.0.1:${addr.port}`;
const rpc: string[] = [];
const intents: string[] = [];
let closed = false;
const creds = { url, login: "102@local", password: "fake", name: "test", domain: "local", ext: "102" };
const hooks = {
  owner: async (number: string) => number === "1" ? "a" : number === "2" ? "b" : null,
  intent: async (uid: string, num: string, dir: "IN" | "OUT") => { intents.push([uid, num, dir].join("/")); },
  closed: () => { closed = true; },
};
const a: PhoneEvent[] = [], b: PhoneEvent[] = [];
function got(events: PhoneEvent[], type: PhoneEvent["type"], id: string) {
  return events.some((e) => e.type === type && "id" in e && e.id === id);
}
try {
  const line = new PbxLine(new WebSocket(url), creds, hooks);
  const leaveA = line.join({ id: "p1", userId: "a", name: "A", send: (e) => a.push(e) });
  const leaveB = line.join({ id: "p2", userId: "b", name: "B", send: (e) => b.push(e) });
  const [remote] = await once(server, "connection") as [WebSocket];
  remote.on("message", (frame) => {
    const m = JSON.parse(frame.toString());
    if (!m.method) return;
    rpc.push(m.method);
    remote.send(JSON.stringify({ id: m.id, result: {} }));
  });
  await until(() => !!a.length && !!b.length);
  assert.deepEqual(a, [{ type: "ready" }]);
  assert.deepEqual(b, a);
  assert.deepEqual(rpc, ["login"]);
  const invite = (id: string, number: string) => remote.send(JSON.stringify({
    id: 77, method: "verto.invite", params: { callID: id, caller_id_number: number, sdp: "offer" },
  }));
  const bye = (id: string) => remote.send(JSON.stringify({ method: "verto.bye", params: { callID: id } }));
  const answer = (id: string) => ({ action: "answer", id, sdp: "answer" } as const);
  const started = Date.now();
  invite("wait", "1");
  invite("answered", "2");
  invite("cancelled", "2");
  invite("unknown", "3");
  await until(() => got(a, "invite", "wait") && got(b, "invite", "answered") && got(a, "invite", "unknown") && got(b, "invite", "unknown"));
  assert.ok(!got(b, "invite", "wait") && !got(a, "invite", "answered"));
  await assert.rejects(line.command("b", "p2", answer("wait")));
  await assert.rejects(line.command("b", "p1", answer("wait")));
  await line.command("b", "p2", answer("answered"));
  bye("cancelled");
  await line.command("a", "p1", { action: "bye", id: "unknown" });
  assert.ok(!rpc.includes("verto.bye"));
  await line.command("b", "p2", { action: "bye", id: "unknown" });
  assert.ok(rpc.includes("verto.bye"));
  bye("answered");
  await until(() => got(b, "bye", "answered"));
  await until(() => got(b, "invite", "wait"), 12_000);
  assert.ok(Date.now() - started >= 10_000);
  assert.ok(!got(a, "invite", "answered") && !got(a, "invite", "cancelled"));
  assert.ok(b.some((e) => e.type === "invite" && e.id === "wait" && e.backup));
  const race = await Promise.allSettled([line.command("b", "p2", answer("wait")), line.command("a", "p1", answer("wait"))]);
  assert.deepEqual(race.map((r) => r.status), ["fulfilled", "rejected"]);
  assert.equal(rpc.filter((s) => s === "verto.answer").length, 2);
  assert.ok(got(a, "dismiss", "wait"));
  assert.deepEqual(intents, ["b/2/IN", "b/1/IN"]);
  await assert.rejects(line.command("a", "p1", { action: "bye", id: "wait" }));
  await line.command("a", "p1", { action: "call", id: "out", number: "101", sdp: "offer" });
  remote.send(JSON.stringify({ method: "verto.answer", params: { callID: "out", sdp: "answer" } }));
  await until(() => got(a, "answer", "out"));
  assert.ok(!got(b, "answer", "out"));
  assert.equal(intents.at(-1), "a/101/OUT");
  await line.command("a", "p1", { action: "dtmf", id: "out", digit: "7" });
  await line.command("a", "p1", { action: "hold", id: "out", held: true });
  await line.command("a", "p1", { action: "bye", id: "out" });
  leaveA();
  assert.equal(closed, false);
  remote.terminate();
  await until(() => closed);
  assert.ok(b.some((e) => e.type === "error" && e.retry));
  leaveB();
  const denied = new PbxLine(new WebSocket(url), creds, hooks);
  const errors: PhoneEvent[] = [];
  denied.join({ id: "p3", userId: "c", name: "C", send: (e) => errors.push(e) });
  const [serverWs] = await once(server, "connection") as [WebSocket];
  const [login] = await once(serverWs, "message");
  serverWs.send(JSON.stringify({ id: JSON.parse(login.toString()).id, error: { code: -32001 } }));
  await until(() => errors.some((e) => e.type === "error" && !e.retry));
  console.log("PBX OK — bitta sessiya, ikki tomonlama navbat, 10 s, javob, rad etish, uzilish, ruxsat va chiquvchi qo'ng'iroqlar.");
} finally {
  for (const ws of server.clients) ws.terminate();
  server.close();
}
