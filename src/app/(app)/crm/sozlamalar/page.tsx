import { notFound } from "next/navigation";
import { Card, CardHeader, PageHeader, Tabs } from "@/components/ui";
import { db } from "@/lib/db";
import { requirePage } from "@/lib/page-guard";
import { canDo } from "@/lib/permissions";
import { ActivityForm, CallAiForm, CallReportButton, ExtForm, HookForm, OptionForm, PipelineForm, ResultForm, StageForm, SyncButton } from "./forms";
import { SITE_URL } from "@/lib/site";
import { crmUsers } from "@/lib/crm/clients";
import { extensions, pbxConfig } from "@/lib/pbx/onlinepbx";
import { dateTime } from "@/lib/format";

const KINDS = [
  { key: "SOURCE", label: "Manba", count: "sourceCustomers" },
  { key: "CLIENT_TYPE", label: "Mijoz turi", count: "typeCustomers" },
  { key: "PRODUCT", label: "Mahsulot", count: "productContacts" },
  { key: "CHANNEL", label: "Aloqa turi", count: "channelContacts" },
  { key: "TAG", label: "Belgilar", count: "tagClients" },
  { key: "LOSS_REASON", label: "Rad sabablari", count: "lossDeals" },
] as const;

/** CRM sozlamalari (menejer): ro'yxatlar, natijalar, faollik chegaralari. O'chirish yo'q — nofaol qilinadi (tarix saqlansin). */
export default async function CrmSettings({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const s = await requirePage("/crm/sozlamalar");
  const manager = canDo(s, "crm", "manage");
  // «Belgilarni sozlash» huquqi bor xodim — faqat Belgilar ro'yxati
  if (!manager && !canDo(s, "crm", "tag_settings")) notFound();
  const sp = await searchParams;
  const tab = manager ? sp.tab ?? "SOURCE" : "TAG";
  const kind = KINDS.find((k) => k.key === tab);
  const items = manager ? [
    ...KINDS.map((k) => ({ key: k.key, label: k.label, href: `/crm/sozlamalar?tab=${k.key}` })),
    { key: "PIPELINE", label: "Voronkalar", href: "/crm/sozlamalar?tab=PIPELINE" },
    { key: "RESULT", label: "Natijalar", href: "/crm/sozlamalar?tab=RESULT" },
    { key: "ACTIVITY", label: "Faollik", href: "/crm/sozlamalar?tab=ACTIVITY" },
    { key: "PBX", label: "Telefoniya", href: "/crm/sozlamalar?tab=PBX" },
  ] : [{ key: "TAG", label: "Belgilar", href: "/crm/sozlamalar?tab=TAG" }];
  return (
    <div className="w-full">
      <PageHeader title="CRM sozlamalari" back={{ href: "/crm", label: "Bosh sahifa" }} />
      <Tabs current={kind ? kind.key : tab} items={items} />
      {kind && <OptionsCard kind={kind.key} label={kind.label} />}
      {tab === "PIPELINE" && <PipelinesCard />}
      {tab === "RESULT" && <ResultsCard />}
      {tab === "ACTIVITY" && <ActivityCard />}
      {tab === "PBX" && <PbxCard />}
    </div>
  );
}

async function OptionsCard({ kind, label }: { kind: (typeof KINDS)[number]["key"]; label: string }) {
  const rows = await db.crmOption.findMany({
    where: { kind }, orderBy: [{ isActive: "desc" }, { sort: "asc" }, { label: "asc" }],
    include: { _count: { select: { sourceCustomers: true, typeCustomers: true, productContacts: true, channelContacts: true, leadSourceContacts: true, tagClients: true, sourceDeals: true, productDeals: true, lossDeals: true } } },
  });
  const used = (r: (typeof rows)[number]) => Object.values(r._count).reduce((n, x) => n + x, 0);
  return (
    <Card>
      <CardHeader title={label} description="Tartib — kichik son tepada. Ishlatilgan qiymat o'chirilmaydi, nofaol qilinadi (yangi tanlovlarda chiqmaydi)" />
      <div className="divide-y divide-slate-100">
        {rows.map((r) => <OptionForm key={r.id} kind={kind} row={{ id: r.id, label: r.label, sort: r.sort, isActive: r.isActive, used: used(r) }} />)}
      </div>
      <div className="mt-2 border-t border-slate-200 pt-2"><OptionForm kind={kind} /></div>
    </Card>
  );
}

/** Sdelka voronkalari va bosqichlari (amoCRM «Воронки»): bosqich nomi, rangi, tartibi. Yopish bosqichlari doim oxirida. */
async function PipelinesCard() {
  const rows = await db.crmPipeline.findMany({
    orderBy: [{ isActive: "desc" }, { sort: "asc" }, { createdAt: "asc" }],
    include: { _count: { select: { deals: true } }, stages: { orderBy: [{ isActive: "desc" }, { sort: "asc" }], include: { _count: { select: { deals: true } } } } },
  });
  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader title="Voronkalar" description="Har voronkaning o'z bosqichlari. Ochiq sdelkasi bor voronka nofaol qilinmaydi"
          info="Yangi voronka standart bosqichlar bilan ochiladi: Saralanmagan, Yangi, Muvaffaqiyatli, Rad etildi. Keyin o'rtaga kerakli bosqichlarni qo'shing (Muzokara, Taklif yuborildi, To'lov…). amoCRM importi o'z voronkalarini avtomatik qo'shadi." />
        <div className="divide-y divide-slate-100">
          {rows.map((p) => <PipelineForm key={p.id} row={{ id: p.id, name: p.name, sort: p.sort, isActive: p.isActive, deals: p._count.deals }} />)}
        </div>
        <div className="mt-2 border-t border-slate-200 pt-2"><PipelineForm /></div>
      </Card>
      {rows.filter((p) => p.isActive).map((p) => (
        <Card key={p.id}>
          <CardHeader title={`${p.name}: bosqichlar`} description="Tartib — kichigi chapda. Sdelkasi bor bosqich nofaol qilinmaydi" />
          <div className="divide-y divide-slate-100">
            {p.stages.map((st) => <StageForm key={st.id} pipelineId={p.id} row={{ id: st.id, name: st.name, kind: st.kind, color: st.color, sort: st.sort, isActive: st.isActive, deals: st._count.deals }} />)}
          </div>
          <div className="mt-2 border-t border-slate-200 pt-2"><StageForm pipelineId={p.id} /></div>
        </Card>
      ))}
    </div>
  );
}

async function ResultsCard() {
  const rows = await db.crmResult.findMany({ orderBy: [{ isActive: "desc" }, { sort: "asc" }], include: { _count: { select: { contacts: true } } } });
  return (
    <Card>
      <CardHeader title="Natijalar" description="Bosqich — voronkadagi eng yuqori yetgan bosqich (1–6). Guruh — formadagi bo'lim va hisobotlar (Otkaz, Kutilayotgan…). «+ kun» — keyingi aloqa sanasi standarti"
        info="Bosqich yoki guruhni o'zgartirsangiz, eski aloqalar ham yangi qoida bo'yicha hisoblanadi (voronka, avto-holat). «Taklif yuborildi», «Qimmat dedi», «Zayafka oldim» hisobotlarda alohida ustun — nomini o'zgartirish mumkin, ma'nosini emas." />
      {rows.map((r) => <ResultForm key={r.id} row={{ id: r.id, label: r.label, stage: r.stage, group: r.group, nextRule: r.nextRule, defaultDays: r.defaultDays, sort: r.sort, isActive: r.isActive, used: r._count.contacts }} />)}
      <div className="mt-2 border-t border-slate-200 pt-1"><ResultForm /></div>
    </Card>
  );
}

async function ActivityCard() {
  const s = await db.companySettings.findUnique({ where: { id: "main" }, select: { crmActiveDays: true, crmColdDays: true, crmTaskStepMin: true } });
  return (
    <Card>
      <CardHeader title="Faollik chegaralari va vazifa vaqti" description="Avto-vazifa 09:00 ga qo'yiladi, band bo'lsa — tanlangan oraliq bilan keyingi bo'sh vaqtga. Mijoz kartochkasidagi belgi: Faol · Sovib qoldi · Eski: qayta aloqa kerak. «Ishlayotgan» → «Eski mijoz» holati ham «Sovib qoldi» chegarasidan" />
      <ActivityForm active={s?.crmActiveDays ?? 30} cold={s?.crmColdDays ?? 90} step={s?.crmTaskStepMin ?? 30} />
    </Card>
  );
}

/** Telefoniya (onlinePBX): ulanish holati, xodim ↔ ichki raqam, tarixni qo'lda olish */
async function PbxCard() {
  const cfg = pbxConfig();
  const [users, st, calls] = await Promise.all([
    crmUsers(),
    db.companySettings.findUnique({ where: { id: "main" }, select: { pbxSyncedAt: true, pbxWebhookKey: true, pbxWebhookAt: true, crmAiEnabled: true, crmAiTelegram: true, crmAiMinTalkSec: true, crmAiFrom: true, crmLiveAi: true, crmLiveSubtitles: true, crmLivePrices: true, crmLiveTips: true, crmAiReport: true, crmAiReportHour: true } }),
    db.crmCall.count(),
  ]);
  const withExt = await db.user.findMany({ where: { id: { in: users.map((u) => u.id) } }, select: { id: true, pbxExt: true, pbxSecret: true } });
  const extOf = new Map(withExt.map((u) => [u.id, u.pbxExt ?? ""]));
  const secretOf = new Set(withExt.filter((u) => u.pbxSecret).map((u) => u.id));
  let pbxExts: { num: string; name: string }[] = [];
  let pbxErr: string | null = null;
  if (cfg) { try { pbxExts = await extensions(); } catch (e) { pbxErr = e instanceof Error ? e.message : String(e); } }
  return (
    <div className="grid gap-4">
      <Card>
        <CardHeader title="onlinePBX" description={cfg ? `Ulangan: ${cfg.domain}` : "Ulanmagan"}
          info="«Qo'ng'iroq» bosilganda avval xodimning ichki raqami (softfon yoki onlinePBX ilovasi) jiringlaydi, ko'targach mijozga ulanadi — mijoz kompaniya raqamini ko'radi. Qo'ng'iroqlar tarixi har daqiqada olinadi: mijoz va xodimga bog'lanadi, o'tkazib yuborilgan kiruvchi qo'ng'iroq «Bugun»ga tushadi, yozuvni kartochkada tinglash mumkin. Ulash: korxona sozlamasiga ONLINEPBX_DOMAIN va ONLINEPBX_API_KEY (onlinePBX kabineti → API)." />
        {cfg ? (
          <div className="grid gap-3 text-sm">
            <p className="text-slate-600">Oxirgi sinxron: <b>{st?.pbxSyncedAt ? dateTime(st.pbxSyncedAt) : "hali yo'q"}</b> · bazada {calls} ta qo'ng'iroq</p>
            {pbxErr && <p className="text-red-600">{pbxErr}</p>}
            {pbxExts.length > 0 && <p className="text-slate-600">onlinePBX ichki raqamlari: {pbxExts.map((x) => `${x.num}${x.name ? ` (${x.name})` : ""}`).join(", ")}</p>}
            <SyncButton />
          </div>
        ) : (
          <p className="text-sm text-slate-600">Korxona sozlamasiga (serverda <code>tenants/&lt;korxona&gt;.env</code>) <code>ONLINEPBX_DOMAIN</code> va <code>ONLINEPBX_API_KEY</code> yozilib, ERP qayta ishga tushirilgach ulanadi. Hozircha «Qo&apos;ng&apos;iroq» telefonning o&apos;zidan (tel:) ishlaydi.</p>
        )}
      </Card>
      {cfg && (
        <Card>
          <CardHeader title="Jonli qo'ng'iroqlar (webhook)" description={st?.pbxWebhookAt ? `Oxirgi hodisa: ${dateTime(st.pbxWebhookAt)}` : "Hali hodisa kelmagan"}
            info="Webhook ulansa, qo'ng'iroq kelishi bilan CRM'da oyna chiqadi (kim qo'ng'iroq qilyapti, oxirgi aloqa) va qo'ng'iroq jurnali soniyalar ichida yangilanadi. Ulanmasa ham ishlaydi — tarix har daqiqada olinadi, faqat oyna chiqmaydi." />
          <ol className="mb-3 list-decimal space-y-1 pl-5 text-sm text-slate-600">
            <li>Quyidagi tugma bilan manzil yarating va nusxalang.</li>
            <li>onlinePBX kabineti → Сервисы → Webhooks → «Добавить», manzilni qo&apos;ying.</li>
            <li>Hodisalar: «Начался звонок», «Дозвон до пользователя», «Ответили на звонок», «Пропущенный звонок», «Звонок завершился» — saqlang.</li>
          </ol>
          <HookForm url={st?.pbxWebhookKey ? `${SITE_URL.replace(/\/+$/, "")}/api/crm/pbx?k=${st.pbxWebhookKey}` : null} />
        </Card>
      )}
      {cfg && <CallAiCard enabled={!!st?.crmAiEnabled} telegram={st?.crmAiTelegram !== false} live={!!st?.crmLiveAi} liveOpts={{ subtitles: st?.crmLiveSubtitles !== false, prices: st?.crmLivePrices !== false, tips: st?.crmLiveTips !== false }} report={st?.crmAiReport !== false} reportHour={st?.crmAiReportHour ?? 19} minTalk={st?.crmAiMinTalkSec ?? 20} from={st?.crmAiFrom ?? null} />}
      <Card>
        <CardHeader title="Xodimlar va ichki raqamlar" description="Qo'ng'iroq qiladigan xodimga onlinePBX'dagi ichki raqamini yozing — brauzer telefoni (ERP'ning o'zidan qo'ng'iroq) avtomatik ulanadi"
          info="Brauzer telefoni uchun parol onlinePBX API'dan avtomatik olinadi (WebRTC paroli) va faqat shu xodimning brauzeriga beriladi. Parol maydoni — faqat API ishlamagan holat uchun zaxira; odatda bo'sh qoldiring. Chiquvchi qo'ng'iroqlar onlinePBX'dagi kompaniya raqamidan chiqadi. Bitta ichki raqamni bir nechta xodimga berish mumkin: qo'ng'iroq ERP'dan kim qilgan yoki brauzer telefonida kim javob bergan bo'lsa, o'shaniki; aniqlanmasa — mijozning mas'uli. Brauzer telefoni bir vaqtda faqat bitta joyda ulanadi. Xodimlar bir-birining mijozini ko'rmasligi uchun Ruxsatlarda «Boshqa xodimlarning mijozlari» belgisini oling." />
        <div className="divide-y divide-slate-100">
          {users.map((u) => <ExtForm key={u.id} userId={u.id} name={u.fullName} ext={extOf.get(u.id) ?? ""} hasSecret={secretOf.has(u.id)} />)}
        </div>
      </Card>
    </div>
  );
}

/** AI qo'ng'iroq tahlili: holat, kalitlar, so'nggi natijalar soni */
async function CallAiCard({ enabled, telegram, live, liveOpts, report, reportHour, minTalk, from }: {
  enabled: boolean; telegram: boolean; live: boolean; liveOpts: { subtitles: boolean; prices: boolean; tips: boolean }; report: boolean; reportHour: number; minTalk: number; from: Date | null;
}) {
  const { callAiReady } = await import("@/lib/crm/call-ai");
  const { sttProvider } = await import("@/lib/telegram/stt");
  const ready = callAiReady();
  const stt = sttProvider();
  const counts = enabled ? await db.crmCall.groupBy({ by: ["aiStatus"], where: { aiStatus: { not: null } }, _count: { _all: true } }) : [];
  const n = (k: string) => counts.find((c) => c.aiStatus === k)?._count._all ?? 0;
  return (
    <Card>
      <CardHeader title="AI qo'ng'iroq tahlili" description={enabled ? `Yoqilgan${from ? ` · ${dateTime(from)} dan` : ""}` : "O'chiq"}
        info="Suhbat tugagach onlinePBX yozuvi matnga o'giriladi (STT) va AI tahlil qiladi: qisqa xulosa, mijoz ehtiyoji, mahsulot va miqdor (katalog narxi bo'yicha taxminiy summa), e'tirozlar, xarid ehtimoli, operator bahosi va maslahat. Suhbatda keyingi qadam kelishilgan bo'lsa («3 kundan keyin qo'ng'iroq qiling») — operatorga shu sanaga vazifa ochiladi. Natija qo'ng'iroq kartasida, mijoz kartasida izoh sifatida va Telegramda. Jonli yordamchi — ERP brauzer telefonida gaplashayotganda: suhbat matni (kim gapirgani bilan), mijoz so'ragan mahsulot narxi (katalog bo'yicha, naqd va QQS bilan, mijozning oxirgi narxi), «nima deyish» va «nimani aniqlash» maslahati; ovoz har 8 soniyada matnga o'giriladi, jimlik yuborilmaydi. Kunlik hisobot belgilangan soatda Telegramga ketadi: direktorga — jami qo'ng'iroqlar, operatorlar, issiq mijozlar va AI kun xulosasi; operatorga — o'z natijasi, maslahat va ertangi AI vazifalari. Hisobot AI tahlilisiz ham (faqat sonlar) ishlaydi. Mijozni suhbat yozib olinayotgani haqida ogohlantiring (onlinePBX'da ovozli xabar)." />
      <div className="grid gap-3 text-sm">
        <p className="text-slate-600">
          Ovozni matnga o&apos;girish: <b>{stt === "mohir" ? "UzbekVoiceAI" : stt === "groq" ? "Groq Whisper" : stt === "openai" ? "OpenAI" : "sozlanmagan"}</b>
          {" · "}Tahlil: <b>{process.env.ANTHROPIC_API_KEY ? "Claude" : "sozlanmagan"}</b>
        </p>
        {!ready && <p className="text-amber-700">Yoqish uchun korxona sozlamasida <code>ANTHROPIC_API_KEY</code> va STT kaliti (<code>MOHIR_API_KEY</code> — o&apos;zbek tili uchun eng aniq, yoki <code>GROQ_API_KEY</code> / <code>OPENAI_API_KEY</code>) bo&apos;lishi kerak.</p>}
        {enabled && <p className="text-slate-600">Tayyor: <b>{n("DONE")}</b> · navbatda/ishlanmoqda: <b>{n("PROCESSING")}</b> · xato: <b>{n("FAILED")}</b> · o&apos;tkazildi: <b>{n("SKIPPED")}</b></p>}
        <CallAiForm enabled={enabled} telegram={telegram} live={live} liveOpts={liveOpts} report={report} reportHour={reportHour} minTalk={minTalk} ready={ready} />
        <div className="border-t border-slate-100 pt-3"><CallReportButton /></div>
      </div>
    </Card>
  );
}
