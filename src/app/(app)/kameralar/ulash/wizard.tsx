"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowLeft, Cctv, Loader2, PlugZap, Radar, Save, Video } from "lucide-react";
import { Badge, Button, Callout, Card, CardHeader, Checkbox, DL, Field, FormError, Input, LinkButton, PasswordInput, Select, StatusSteps } from "@/components/ui";
import type { CheckedDevice, FoundDevice } from "@/lib/kamera/tasks";
import { LivePlayer } from "../player";
import { addDevice, checkDevice, scanDevices, type CheckInput } from "./actions";
import { canSeal, seal } from "./seal";

export type WizardAgent = {
  id: string; name: string; version: string | null; alive: boolean; fresh: boolean; publicKey: string | null; keyMismatch: boolean; mark: string | null;
  cameras: { id: string; name: string }[];
};
type Kind = CheckInput["kind"];
const KINDS: Record<Kind, string> = { auto: "Avtomatik aniqlash", hikvision: "Hikvision", dahua: "Dahua", onvif: "Boshqa (ONVIF)", rtsp: "RTSP havola" };
const TYPES = { nvr: "Registrator (NVR)", dvr: "Registrator (DVR)", camera: "IP kamera" };
const STEPS = [{ key: "device", label: "Qurilma" }, { key: "channels", label: "Kameralarni tanlash" }, { key: "done", label: "Jonli ko'rinish" }];
const LOCAL = "http://127.0.0.1:8377";
const LOST = "Server bilan aloqa uzildi — qayta urinib ko'ring";

const isPrivate = (h: string) => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m || m.slice(1).some((x) => Number(x) > 255)) return false;
  const a = Number(m[1]), b = Number(m[2]);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
};
const okPort = (n: number) => Number.isInteger(n) && n >= 1 && n <= 65_535;

type Draft = { name: string; type: "" | keyof typeof TYPES; kind: Kind; host: string; https: boolean; port: string; rtspPort: string; channel: string; siteId: string; location: string };
const EMPTY: Draft = { name: "", type: "", kind: "auto", host: "", https: false, port: "80", rtspPort: "", channel: "", siteId: "", location: "" };
type Site = { id: string; name: string };

/** Ulash ustasi: kompyuter → qurilma (qidirish yoki qo'lda) → tekshirish → kanallarni tanlash → saqlash → jonli ko'rinish. */
export function ConnectWizard({ agents, sites }: { agents: WizardAgent[]; sites: Site[] }) {
  const [agentId, setAgent] = useState((agents.find((a) => a.alive && a.fresh) ?? agents[0]!).id);
  const agent = agents.find((a) => a.id === agentId) ?? agents[0]!;
  const [form, setForm] = useState<Draft>(EMPTY);
  const [device, setDevice] = useState<CheckedDevice | null>(null);
  /** Saqlashdan oldingi kameralar — yangi qo'shilganini topish uchun */
  const [before, setBefore] = useState<string[] | null>(null);
  const step = before ? "done" : device ? "channels" : "device";

  const problem = agent.keyMismatch
    ? <Callout tone="danger" title="Dastur kaliti o'zgargan">
      <p>Kompyuterdagi dastur boshqa kalit bilan ulandi, shuning uchun parol so&apos;ralmaydi. Dasturni o&apos;zingiz qayta o&apos;rnatgan bo&apos;lsangiz, «Qurilmalar» bo&apos;limidan yangi o&apos;rnatish faylini olib ishga tushiring. O&apos;rnatmagan bo&apos;lsangiz, kompyuterni tekshiring.</p>
      <LinkButton href="/kameralar/qurilmalar" size="sm" variant="secondary" className="mt-2">Qurilmalar</LinkButton>
    </Callout>
    : !agent.alive
      ? <Callout tone="warning" title="Kompyuter aloqada emas">Kompyuter yoniq va internetga ulanganini tekshiring. Dastur hali o&apos;rnatilmagan bo&apos;lsa, o&apos;rnatish faylini shu kompyuterda ishga tushiring.</Callout>
      : !agent.fresh
        ? <Callout tone="warning" title={`Dastur eski${agent.version ? ` (${agent.version})` : ""}`}>ERP ichidan ulash 1.4.0 versiyadan ishlaydi. Dastur odatda o&apos;zi yangilanadi. Bir soatda yangilanmasa, «Qurilmalar» bo&apos;limidan yangi o&apos;rnatish faylini oling yoki qurilmani o&apos;sha kompyuterning o&apos;zida {LOCAL} sahifasida ulang.</Callout>
        : !agent.publicKey
          ? <Callout tone="warning" title="Dastur kaliti hali kelmadi">Bir daqiqadan keyin sahifani yangilang.</Callout>
          : null;

  return (
    <Card>
      <CardHeader title="Qurilma ulash" icon={PlugZap} info={<><p>Qurilma login va paroli shu brauzerda zavod kompyuterining kaliti bilan shifrlanadi: ERP bazasida saqlanmaydi, shifrlangan holda uzatiladi. Uni faqat o&apos;sha kompyuter ocha oladi.</p><p>«Kalit izi» shu kompyuterdagi {LOCAL} sahifasida ham ko&apos;rinadi. Ikkalasi bir xil bo&apos;lsa, parol to&apos;g&apos;ri kompyuterga ketyapti.</p></>} />
      <div className="mb-5"><StatusSteps steps={STEPS} current={step} /></div>
      {step === "device" && <>
        <div className="mb-4 flex flex-wrap items-end gap-x-4 gap-y-2">
          <Field label="Zavod kompyuteri" className="w-full sm:w-72">
            <Select value={agent.id} onChange={(e) => setAgent(e.target.value)}>{agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>
          </Field>
          <div className="flex min-h-10 flex-wrap items-center gap-2 text-sm text-slate-500">
            {agent.alive ? <Badge color="green">Aloqada</Badge> : <Badge color="red">Aloqa yo&apos;q</Badge>}
            {agent.version && <span>versiya {agent.version}</span>}
            {agent.mark && <span>Kalit izi: <span className="font-mono text-slate-700">{agent.mark}</span></span>}
          </div>
        </div>
        {problem ?? <DeviceStep key={agent.id} agent={agent} sites={sites} form={form} setForm={setForm} onDevice={setDevice} />}
      </>}
      {step === "channels" && <ChannelStep agent={agent} device={device!} form={form} onBack={() => setDevice(null)} onSaved={() => setBefore(agent.cameras.map((c) => c.id))} />}
      {step === "done" && <DoneStep agent={agent} before={before!} onAgain={() => { setBefore(null); setDevice(null); setForm(EMPTY); }} />}
    </Card>
  );
}

function DeviceStep({ agent, sites, form, setForm, onDevice }: {
  agent: WizardAgent; sites: Site[]; form: Draft; setForm: React.Dispatch<React.SetStateAction<Draft>>; onDevice: (d: CheckedDevice) => void;
}) {
  const [found, setFound] = useState<FoundDevice[] | null>(null);
  const [busy, setBusy] = useState<"scan" | "check" | null>(null);
  const [error, setError] = useState("");
  // Login, parol va havola React holatida saqlanmaydi va maydonlarda `name` yo'q — hech qanday forma so'roviga tushmaydi
  const user = useRef<HTMLDivElement>(null), pass = useRef<HTMLDivElement>(null), url = useRef<HTMLDivElement>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const set = (v: Partial<Draft>) => { setError(""); setForm((f) => ({ ...f, ...v })); };
  const rtsp = form.kind === "rtsp", ch = form.channel || "1";
  const sealable = canSeal();

  const scan = async () => {
    setBusy("scan"); setError("");
    const r = await scanDevices(agent.id).catch(() => ({ error: LOST }));
    if (!alive.current) return;
    setBusy(null);
    if ("error" in r) setError(r.error); else setFound(r.devices);
  };
  const read = (box: React.RefObject<HTMLDivElement | null>) => box.current?.querySelector("input")?.value ?? "";
  /** Qiymatni oladi va maydonni darhol tozalaydi */
  const grab = (box: React.RefObject<HTMLDivElement | null>) => { const v = read(box), el = box.current?.querySelector("input"); if (el) el.value = ""; return v; };

  const check = async () => {
    setError("");
    if (!sealable) return;
    let host = form.host.trim(), port = Number(form.port);
    if (rtsp) {
      const m = /^rtsp:\/\/(?:.*@)?([\d.]+)(?::(\d{1,5}))?(?:\/|$)/i.exec(read(url).trim());
      if (!m) return setError("Havola rtsp:// bilan boshlansin va ichida IP manzil bo'lsin");
      host = m[1]!; port = Number(m[2] ?? 554);
    }
    if (!isPrivate(host)) return setError("Ichki tarmoqdagi IP manzilni yozing, masalan 192.168.1.64");
    const rtspPort = !rtsp && form.rtspPort ? Number(form.rtspPort) : undefined, channel = !rtsp && form.channel ? Number(form.channel) : undefined;
    if (!okPort(port) || (rtspPort !== undefined && !okPort(rtspPort))) return setError("Port 1 dan 65535 gacha bo'lsin");
    if (channel !== undefined && !(Number.isInteger(channel) && channel >= 1 && channel <= 999)) return setError("Kanal raqami 1 dan 999 gacha bo'lsin");
    if (!rtsp && (!read(user).trim() || !read(pass))) return setError("Login va parolni kiriting");
    setBusy("check");
    try {
      // Har urinishda yangi vaqt va yangi shifr: bitta shifr ikki marta qabul qilinmaydi
      const target = { host, port, https: !rtsp && form.https, kind: form.kind, at: Date.now() };
      const secret = await seal(agent.publicKey!, rtsp ? { user: "", pass: "", url: grab(url).trim() } : { user: read(user).trim(), pass: grab(pass) }, target);
      const r = await checkDevice(agent.id, { ...target, rtspPort, channel, secret }).catch(() => ({ error: LOST }));
      if (!alive.current) return;
      if ("error" in r) setError(r.error); else onDevice(r.device);
    } catch (e) { if (alive.current) setError(e instanceof Error && e.message ? e.message : "Parol shifrlanmadi — sahifani yangilang"); }
    finally { if (alive.current) setBusy(null); }
  };

  return (
    <div className="space-y-5">
      <div>
        <Button type="button" variant="secondary" disabled={!!busy} onClick={scan}>{busy === "scan" ? <><Loader2 className="size-4 animate-spin motion-reduce:animate-none" />Qidirilmoqda…</> : <><Radar className="size-4" />Tarmoqdan qidirish</>}</Button>
        {found?.length === 0 && <p role="status" className="mt-3 text-sm text-slate-500">Qurilma topilmadi. IP manzilni pastda qo&apos;lda yozing.</p>}
        {!!found?.length && (
          <ul className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {found.map((d) => (
              <li key={`${d.host}:${d.port}`}>
                <button type="button" disabled={d.added} aria-pressed={form.host === d.host && form.port === String(d.port)} onClick={() => set({ host: d.host, port: String(d.port), https: d.port === 443, kind: d.kind ?? "auto" })}
                  className="flex w-full items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 text-left text-sm transition enabled:hover:border-slate-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 disabled:opacity-60 aria-pressed:border-brand-500 aria-pressed:ring-3 aria-pressed:ring-brand-500/25">
                  <span className="min-w-0"><span className="block font-semibold tabular text-slate-900">{d.host}{d.port !== 80 && `:${d.port}`}</span><span className="block truncate text-xs text-slate-500">{[d.kind && KINDS[d.kind], d.model].filter(Boolean).join(" · ") || "Ishlab chiqaruvchi noma'lum"}</span></span>
                  {d.added ? <Badge color="green">Qo&apos;shilgan</Badge> : d.far && <Badge color="amber">Boshqa tarmoq</Badge>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <form method="post" data-no-memory className="space-y-4" onSubmit={(e) => { e.preventDefault(); if (!busy) void check(); }}>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Qurilma nomi"><Input value={form.name} maxLength={80} placeholder="Masalan: Asosiy registrator" onChange={(e) => set({ name: e.target.value })} /></Field>
          <Field label="Qurilma turi"><Select value={form.type} onChange={(e) => set({ type: e.target.value as Draft["type"] })}><option value="">O&apos;zi aniqlansin</option>{Object.entries(TYPES).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
          <Field label="Ishlab chiqaruvchi"><Select value={form.kind} onChange={(e) => set({ kind: e.target.value as Kind })}>{Object.entries(KINDS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
          {!rtsp && <>
            <Field label="IP manzil"><Input value={form.host} required inputMode="decimal" autoComplete="off" placeholder="192.168.1.64" onChange={(e) => set({ host: e.target.value })} /></Field>
            <Field label="Ulanish turi"><Select value={form.https ? "1" : ""} onChange={(e) => { const https = !!e.target.value; set({ https, port: ["80", "443", ""].includes(form.port) ? (https ? "443" : "80") : form.port }); }}><option value="">HTTP</option><option value="1">HTTPS</option></Select></Field>
            <Field label={form.https ? "HTTPS port" : "HTTP port"}><Input value={form.port} required inputMode="numeric" autoComplete="off" onChange={(e) => set({ port: e.target.value })} /></Field>
            <Field label="RTSP port"><Input value={form.rtspPort} inputMode="numeric" autoComplete="off" placeholder="554" onChange={(e) => set({ rtspPort: e.target.value })} /></Field>
            <Field label="Kanal raqami"><Input value={form.channel} inputMode="numeric" autoComplete="off" placeholder="Hammasi" onChange={(e) => set({ channel: e.target.value })} /></Field>
          </>}
          <Field label="Filial yoki obyekt"><Select value={form.siteId} onChange={(e) => set({ siteId: e.target.value })}><option value="">Tanlanmagan</option>{sites.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
          <Field label="Joylashuvi"><Input value={form.location} maxLength={120} placeholder="Masalan: 2-darvoza" onChange={(e) => set({ location: e.target.value })} /></Field>
        </div>
        {!sealable
          ? <Callout tone="warning" title="Bu sahifada parolni shifrlab bo'lmaydi">ERP himoyalanmagan (http) manzilda ochilgan, brauzer bunday sahifada shifrlashga ruxsat bermaydi. Parol ochiq yuborilmaydi. ERP&apos;ni https manzilda oching yoki qurilmani zavod kompyuterining o&apos;zida {LOCAL} sahifasida ulang.</Callout>
          : <>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {rtsp
                ? <div key="url" ref={url} className="sm:col-span-2"><Field label="RTSP havola"><PasswordInput required autoComplete="new-password" placeholder="rtsp://login:parol@192.168.1.64:554/..." /></Field></div>
                : <>
                  <div key="user" ref={user}><Field label="Login"><Input required autoComplete="off" autoCapitalize="none" spellCheck={false} data-any-script /></Field></div>
                  <div key="pass" ref={pass}><Field label="Parol"><PasswordInput required autoComplete="new-password" /></Field></div>
                </>}
            </div>
            <p className="text-xs text-slate-500">Login va parol ERP bazasida saqlanmaydi, shifrlangan holda uzatiladi. Xato bo&apos;lsa parolni qayta kiritasiz.</p>
          </>}
        {form.kind === "hikvision" && (
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-600">
            {([["Asosiy oqim", "01"], ["Yengil oqim", "02"]] as const).map(([l, n]) => <div key={n} className="flex flex-wrap gap-x-2"><span className="w-24">{l}</span><code className="break-all text-slate-900">rtsp://{form.host || "IP"}:{form.rtspPort || "554"}/Streaming/Channels/{ch}{n}</code></div>)}
          </div>
        )}
        <FormError error={error} />
        <div className="flex flex-wrap items-center gap-3">
          <Button disabled={!!busy || !sealable}>{busy === "check" ? <><Loader2 className="size-4 animate-spin motion-reduce:animate-none" />Tekshirilmoqda…</> : <><PlugZap className="size-4" />Ulanishni tekshirish</>}</Button>
          {busy === "check" && <span role="status" className="text-sm text-slate-500">Kanallar va suratlar olinmoqda, bir daqiqagacha cho&apos;zilishi mumkin</span>}
        </div>
      </form>
    </div>
  );
}

function ChannelStep({ agent, device, form, onBack, onSaved }: { agent: WizardAgent; device: CheckedDevice; form: Draft; onBack: () => void; onSaved: () => void }) {
  const model = [device.brand, device.model].filter(Boolean).join(" ");
  const [name, setName] = useState(form.name.trim() || model.slice(0, 80) || "Qurilma");
  /** Ulanmagan kanallar sukutda belgilanmaydi — registratordagi bo'sh joylar ro'yxatni to'ldirmasin */
  const [on, setOn] = useState(() => new Set(device.channels.filter((c) => c.online !== false).map((c) => c.ch)));
  const [names, setNames] = useState<Record<number, string>>(() => Object.fromEntries(device.channels.map((c) => [c.ch, c.name.slice(0, 80)])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const all = device.channels.length > 0 && on.size === device.channels.length;
  const toggle = (ch: number) => setOn((s) => { const n = new Set(s); if (!n.delete(ch)) n.add(ch); return n; });

  const save = async () => {
    setBusy(true); setError("");
    const channels = device.channels.filter((c) => on.has(c.ch)).map((c) => ({ ch: c.ch, name: names[c.ch]?.trim() ?? "" }));
    const r = await addDevice(agent.id, { token: device.token, name: name.trim(), siteId: form.siteId || null, location: form.location.trim() || null, channels }).catch(() => ({ error: LOST, ok: false }));
    if (r?.ok) return onSaved();
    setBusy(false); setError(r?.error ?? "Saqlanmadi");
  };

  return (
    <div className="space-y-5">
      <div className="grid gap-5 lg:grid-cols-2">
        <DL items={[
          { k: "Qurilma", v: model || "noma'lum" }, { k: "Turi", v: TYPES[device.type] }, { k: "Seriya raqami", v: device.serial ?? "noma'lum" },
          { k: "Dastur versiyasi", v: device.firmware ?? "noma'lum" }, { k: "Kanallar", v: device.channels.length },
        ]} />
        <div className="space-y-3">
          <Field label="Qurilma nomi"><Input value={name} required maxLength={80} onChange={(e) => setName(e.target.value)} /></Field>
          {form.type && form.type !== device.type && <Callout tone="warning">Siz «{TYPES[form.type]}» deb tanladingiz, qurilma esa «{TYPES[device.type]}» deb javob berdi. To&apos;g&apos;ri qurilma ekanini tekshiring.</Callout>}
          {device.duplicate && <Callout tone="warning" title="Bu qurilma allaqachon ulangan">«{device.duplicate}» nomi bilan qo&apos;shilgan. Kameralar ikki marta chiqmasligi uchun qayta saqlanmaydi.</Callout>}
        </div>
      </div>
      {device.channels.length === 0
        ? <Callout tone="warning">Qurilmada kanal topilmadi. Kamera ulanganini va hisobga ko&apos;rish huquqi berilganini tekshiring.</Callout>
        : <>
          <Checkbox label={`Hammasini belgilash (${on.size} / ${device.channels.length})`} checked={all} onChange={() => setOn(all ? new Set() : new Set(device.channels.map((c) => c.ch)))} />
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
            {device.channels.map((c) => (
              <li key={c.ch} className={`overflow-hidden rounded-xl border bg-white ${on.has(c.ch) ? "border-brand-500" : "border-slate-200"}`}>
                <div className="relative aspect-video cursor-pointer bg-neutral-900" onClick={() => toggle(c.ch)}>
                  {c.shot
                    // eslint-disable-next-line @next/next/no-img-element -- qurilmadan kelgan bir martalik surat
                    ? <img src={`data:image/jpeg;base64,${c.shot}`} alt={`${c.ch}-kanal tasviri`} className="size-full object-cover" />
                    : <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 text-xs text-neutral-400"><Cctv className="size-7" />Surat kelmadi</span>}
                </div>
                <div className="space-y-2 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <Checkbox label={`${c.ch}-kanal`} checked={on.has(c.ch)} onChange={() => toggle(c.ch)} />
                    {c.online === false ? <Badge color="red">Ulanmagan</Badge> : c.online ? <Badge color="green">Aloqada</Badge> : <Badge>Holati noma&apos;lum</Badge>}
                  </div>
                  <Input aria-label={`${c.ch}-kanal nomi`} value={names[c.ch] ?? ""} maxLength={80} placeholder={`Kamera ${c.ch}`} disabled={!on.has(c.ch)} onChange={(e) => setNames((n) => ({ ...n, [c.ch]: e.target.value }))} />
                  <p className="text-xs text-slate-500">{[c.main?.width && c.main.height && `${c.main.width}×${c.main.height}`, c.main?.codec, !c.sub && "yengil oqim aniqlanmadi", c.ptz && "buriladi", c.audio && "ovozli"].filter(Boolean).join(" · ")}</p>
                </div>
              </li>
            ))}
          </ul>
        </>}
      <FormError error={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="button" disabled={busy || !on.size || !name.trim() || !!device.duplicate} onClick={save}>{busy ? <><Loader2 className="size-4 animate-spin motion-reduce:animate-none" />Saqlanmoqda…</> : <><Save className="size-4" />{on.size} ta kamerani saqlash</>}</Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={onBack}><ArrowLeft className="size-4" />Orqaga</Button>
      </div>
    </div>
  );
}

function DoneStep({ agent, before, onAgain }: { agent: WizardAgent; before: string[]; onAgain: () => void }) {
  const router = useRouter();
  const added = agent.cameras.filter((c) => !before.includes(c.id));
  const [pick, setPick] = useState<string | null>(null);
  const cam = added.find((c) => c.id === pick) ?? added[0];
  const waiting = !cam;
  // Saqlangandan keyin sahifa o'zi yangilanadi; kechiksa bir necha marta so'raladi
  useEffect(() => {
    if (!waiting) return;
    let n = 0;
    const t = setInterval(() => { if (++n > 10) clearInterval(t); else router.refresh(); }, 3_000);
    return () => clearInterval(t);
  }, [waiting, router]);
  return (
    <div className="space-y-4">
      {cam ? <>
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="text-sm text-slate-700">{added.length} ta kamera qo&apos;shildi. Tasvir kelishini tekshiring:</p>
          {added.length > 1 && <Select aria-label="Kamera" value={cam.id} onChange={(e) => setPick(e.target.value)} className="w-64">{added.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>}
        </div>
        <div className="relative aspect-video max-h-[60vh] w-full overflow-hidden rounded-xl bg-black"><LivePlayer key={cam.id} id={cam.id} main={false} /></div>
      </> : <p role="status" className="text-sm text-slate-500">Kameralar saqlandi, ro&apos;yxat yangilanmoqda…</p>}
      <div className="flex flex-wrap gap-2">
        <LinkButton href="/kameralar/jonli"><Video className="size-4" />Jonli kuzatuv</LinkButton>
        <LinkButton href="/kameralar/sozlamalar" variant="secondary">Nomi va joyini sozlash</LinkButton>
        <Button type="button" variant="ghost" onClick={onAgain}>Yana qurilma ulash</Button>
      </div>
    </div>
  );
}
