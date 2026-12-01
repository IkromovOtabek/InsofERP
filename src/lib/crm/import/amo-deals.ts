import { randomBytes } from "node:crypto";
import type { CrmStageKind, Prisma } from "@/generated/prisma";
import { fieldByName, type AmoField, type AmoLead } from "@/lib/amocrm/api";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { flatName } from "@/lib/excel";
import { normalizePhone } from "@/lib/phone";
import { toLatin } from "@/lib/translit";
import { good, type AmoDump, type AmoMapping, type AmoNote } from "./amo";
import { optionIndex } from "./plan";

/**
 * amoCRM importining 2-qismi (mijozlar va aloqalar `applyPlan` bilan yozilgandan keyin): voronka va bosqichlar, sdelkalar
 * (summa, mahsulot, rad sababi, UTM), vazifalar (ochiq va bajarilgan), izohlar, qo'ng'iroqlar (onlinePBX uuid bo'yicha —
 * sinxron allaqachon olgan bo'lsa takrorlanmaydi) va teglar. Hammasi amoCRM id kaliti bilan — qayta ishga tushirish xavfsiz.
 * Sdelka mijozi — shu sdelkadan yozilgan aloqa (`importKey = amo:lead:<id>`) mijozi.
 */

/** amoCRM tizim va ruscha bosqich nomlari → o'zbekcha (qolgani lotinga o'giriladi) */
const STAGE_NAME: Record<string, string> = {
  "неразобранное": "Saralanmagan", "успешно реализовано": "Muvaffaqiyatli", "закрыто и не реализовано": "Rad etildi",
  "оплата/закрытие сделки": "To'lov / yopildi", "квалифицирован": "Saralangan", "холодные звонки": "Sovuq qo'ng'iroqlar",
  "новый лид": "Yangi lid", "взят в работу": "Ishga olindi", "перезвон позже": "Keyinroq qo'ng'iroq", "оплата": "To'lov",
  "прораб": "Prorab", "постоянный клиент": "Doimiy mijoz",
};
const lat = (v: string | null) => (v ? toLatin(v).trim() || null : null);
const stageName = (n: string) => STAGE_NAME[n.toLowerCase().trim()] ?? lat(n) ?? n;
const PIPE_NAME: Record<string, string> = { "воронка": "Asosiy" };
const COLORS = ["blue", "violet", "amber", "slate", "green"];
/** Telefoniya avtomatik qo'ygan teglar — mijoz belgisi emas */
const NOISE_TAG = /^(исходящий|входящий|клиент не ответил|пропущенный|merged|excel|fb\d+|\d{7,})$/i;
/** amoCRM standart rad sabablari → bizning ro'yxat kodlari */
const LOSS_CODE: [RegExp, string][] = [[/дорог|qimmat/i, "qimmat"], [/потребност/i, "ehtiyoj"], [/услови/i, "shart"], [/других|конкурент/i, "raqobat"], [/регион/i, "hudud"], [/неверн|номер/i, "raqam"], [/ответа нет|не отвеча|звонили/i, "javobsiz"]];
const TASK_KIND: Record<number, string> = { 1: "CALL", 2: "MEETING" };
const UTM = /^(utm_\w+|roistat|referrer|from|gclid|yclid|fbclid|gclientid|_ym_uid|openstat_\w+)$/;

const unix = (n: number | null | undefined) => (n ? new Date(n * 1000) : null);
const fieldValue = (f: AmoField[] | null, re: RegExp) => fieldByName(f, re);
const num = (v: string | null) => {
  if (!v) return null;
  const m = v.replace(/\s+/g, "").replace(",", ".").match(/\d+(\.\d+)?/);
  const n = m ? Number(m[0]) : NaN;
  return Number.isFinite(n) && n > 0 && n < 1e9 ? n : null;
};

function stageKind(id: number, type: number): CrmStageKind {
  if (id === 142) return "WON";
  if (id === 143) return "LOST";
  return type === 1 ? "UNSORTED" : "OPEN";
}

export async function applyAmoDeals(dump: AmoDump, map: AmoMapping, userId: string, dryRun: boolean): Promise<string[]> {
  const info: string[] = [];
  const user = (id: number | null | undefined) => (id ? map.users[String(id)] || null : null);

  // ── Mijoz moslamasi: sdelka → aloqa (applyPlan yozgan) → mijoz; kontakt/kompaniya → birinchi sdelkasi
  const leadCustomer = new Map<number, string>();
  if (!dryRun) {
    const keys = dump.leads.map((l) => `amo:lead:${l.id}`);
    for (let i = 0; i < keys.length; i += 2000) {
      const rows = await db.crmContact.findMany({ where: { importKey: { in: keys.slice(i, i + 2000) } }, select: { importKey: true, customerId: true } });
      for (const r of rows) leadCustomer.set(Number(r.importKey!.slice(9)), r.customerId);
    }
  }
  const contactLead = new Map<number, number>(), companyLead = new Map<number, number>();
  for (const l of [...dump.leads].sort((a, b) => a.created_at - b.created_at)) {
    for (const k of l._embedded?.contacts ?? []) if (!contactLead.has(k.id)) contactLead.set(k.id, l.id);
    for (const k of l._embedded?.companies ?? []) if (!companyLead.has(k.id)) companyLead.set(k.id, l.id);
  }
  const leadOf = (type: string, id: number) => (type === "leads" ? id : type === "contacts" ? contactLead.get(id) : type === "companies" ? companyLead.get(id) : undefined);

  // ── 1) Voronkalar va bosqichlar
  const stageId = new Map<string, string>(); // `${pipe}:${status}` → CrmStage.id
  const stageKindOf = new Map<string, CrmStageKind>();
  const stagePipe = new Map<string, string>(); // CrmStage.id → CrmPipeline.id
  let pipesNew = 0, stagesNew = 0;
  for (const [pi, p] of dump.pipelines.entries()) {
    const existing = await db.crmPipeline.findUnique({ where: { amoId: p.id }, include: { stages: true } });
    if (!existing) pipesNew++;
    if (dryRun) {
      for (const st of p._embedded.statuses) { stageKindOf.set(`${p.id}:${st.id}`, stageKind(st.id, st.type)); if (!existing?.stages.some((x) => x.amoId === st.id)) stagesNew++; }
      continue;
    }
    const pipe = existing ?? await db.crmPipeline.create({ data: { name: PIPE_NAME[p.name.toLowerCase()] ?? lat(p.name) ?? p.name, amoId: p.id, sort: 100 + pi * 10 } });
    let open = 0;
    for (const st of p._embedded.statuses) {
      const kind = stageKind(st.id, st.type);
      let row = existing?.stages.find((x) => x.amoId === st.id);
      if (!row) {
        row = await db.crmStage.create({
          data: {
            pipelineId: pipe.id, amoId: st.id, kind, name: kind === "WON" ? "Muvaffaqiyatli" : kind === "LOST" ? "Rad etildi" : stageName(st.name),
            color: kind === "WON" ? "green" : kind === "LOST" ? "red" : kind === "UNSORTED" ? "slate" : COLORS[open++ % COLORS.length],
            sort: kind === "WON" ? 900 : kind === "LOST" ? 910 : kind === "UNSORTED" ? 0 : Math.min(899, 10 + st.sort),
          },
        });
        stagesNew++;
      }
      stageId.set(`${p.id}:${st.id}`, row.id);
      stagePipe.set(row.id, pipe.id);
      stageKindOf.set(`${p.id}:${st.id}`, kind);
    }
  }
  info.push(`Voronkalar: ${dump.pipelines.length} (yangi ${pipesNew}), bosqichlar yangi: ${stagesNew}`);

  // ── 2) Ro'yxatlar: mahsulot, manba, rad sababi
  const opts = await optionIndex();
  const created = new Map<string, string>();
  const optionId = async (kind: "PRODUCT" | "SOURCE" | "LOSS_REASON" | "TAG", label: string | null): Promise<string | null> => {
    const r = opts.resolve(kind, label);
    if (r.id || !r.label) return r.id;
    if (dryRun) return null;
    const k = `${kind}:${flatName(r.label)}`;
    if (!created.has(k)) {
      const o = await db.crmOption.create({ data: { kind, code: `amo_${randomBytes(4).toString("hex")}`, label: r.label.slice(0, 120), sort: 100 } });
      created.set(k, o.id);
    }
    return created.get(k)!;
  };
  const lossById = new Map<number, string | null>();
  const lossRows = await db.crmOption.findMany({ where: { kind: "LOSS_REASON" }, select: { id: true, code: true } });
  for (const lr of dump.lossReasons) {
    const code = LOSS_CODE.find(([re]) => re.test(lr.name))?.[1];
    lossById.set(lr.id, lossRows.find((x) => x.code === code)?.id ?? await optionId("LOSS_REASON", lat(lr.name)));
  }

  // ── 3) Sdelkalar
  const have = new Map<number, string>();
  for (let i = 0; i < dump.leads.length; i += 2000) {
    const rows = await db.crmDeal.findMany({ where: { amoId: { in: dump.leads.slice(i, i + 2000).map((l) => l.id) } }, select: { id: true, amoId: true } });
    rows.forEach((r) => have.set(r.amoId!, r.id));
  }
  const dealOf = new Map<number, string>(have);
  const custName = new Map<string, string>();
  if (!dryRun) {
    const ids = [...new Set(leadCustomer.values())];
    for (let i = 0; i < ids.length; i += 2000) (await db.customer.findMany({ where: { id: { in: ids.slice(i, i + 2000) } }, select: { id: true, name: true } })).forEach((c) => custName.set(c.id, c.name));
  }
  let dealsNew = 0, dealsSkip = 0, won = 0, lost = 0, open = 0;
  for (const l of dump.leads) {
    const key = `${l.pipeline_id}:${l.status_id}`;
    const kind = stageKindOf.get(key);
    if (kind === "WON") won++; else if (kind === "LOST") lost++; else open++;
    if (have.has(l.id)) continue;
    const customerId = leadCustomer.get(l.id);
    if (dryRun) { dealsNew++; continue; }
    const sid = stageId.get(key);
    if (!customerId || !sid) { dealsSkip++; continue; }
    const f = l.custom_fields_values;
    const utm: Record<string, string> = {};
    for (const x of f ?? []) if (x.field_name && UTM.test(x.field_name) && x.values?.[0]?.value != null && x.values[0].value !== "") utm[x.field_name] = String(x.values[0].value).slice(0, 300);
    const qtyText = fieldValue(f, /^сони$|количеств/i);
    const qty = num(qtyText);
    const owner = user(l.responsible_user_id);
    const lossId = kind === "LOST" ? (l as AmoLead & { loss_reason_id?: number | null }).loss_reason_id : null;
    const row = await db.crmDeal.create({
      data: {
        amoId: l.id, customerId, pipelineId: stagePipe.get(sid)!, stageId: sid,
        name: (good(l.name) ?? custName.get(customerId) ?? `Sdelka #${l.id}`).slice(0, 200),
        amount: l.price ?? 0, ownerId: owner, createdById: owner,
        productId: await optionId("PRODUCT", lat(fieldValue(f, /махсулот|mahsulot|товар/i))),
        quantity: qty, objectType: lat(fieldValue(f, /курилиш|qurilish/i)), objectPlace: lat(fieldValue(f, /обект|объект|obyekt/i)),
        sourceId: await optionId("SOURCE", lat(fieldValue(f, /каттан|qayerdan|источник/i))),
        lossReasonId: lossId ? lossById.get(lossId) ?? null : null,
        note: qtyText && !qty ? `Soni: ${qtyText}` : null,
        utm: Object.keys(utm).length ? utm : undefined,
        createdAt: unix(l.created_at) ?? new Date(), stageChangedAt: unix(l.updated_at) ?? new Date(),
        closedAt: kind === "WON" || kind === "LOST" ? unix(l.closed_at) ?? unix(l.updated_at) : null,
      },
    });
    dealOf.set(l.id, row.id);
    dealsNew++;
  }
  info.push(`Sdelkalar: ${dump.leads.length} (ochiq ${open}, muvaffaqiyatli ${won}, rad ${lost}); yangi yoziladi: ${dealsNew}, bazada bor: ${have.size}${dealsSkip ? `, mijozsiz o'tkazildi: ${dealsSkip}` : ""}`);

  // ── 4) Teglar → mijoz belgilari
  let tagLinks = 0;
  const tagNames = new Set<string>();
  for (const l of dump.leads) for (const t of l._embedded?.tags ?? []) if (!NOISE_TAG.test(t.name.trim())) tagNames.add(t.name.trim());
  if (!dryRun) {
    for (const l of dump.leads) {
      const customerId = leadCustomer.get(l.id);
      if (!customerId) continue;
      for (const t of l._embedded?.tags ?? []) {
        if (NOISE_TAG.test(t.name.trim())) continue;
        const optId = await optionId("TAG", t.name.trim());
        if (!optId) continue;
        const r = await db.crmClientTag.createMany({ data: [{ customerId, optionId: optId }], skipDuplicates: true });
        tagLinks += r.count;
      }
    }
  }
  info.push(`Teglar: ${tagNames.size} xil${tagNames.size ? ` (${[...tagNames].slice(0, 8).join(", ")}${tagNames.size > 8 ? "…" : ""})` : ""}${dryRun ? "" : `, mijozlarga qo'yildi: ${tagLinks}`}`);

  // ── 5) Vazifalar
  const taskKeys = dump.tasks.map((t) => `amo:task:${t.id}`);
  const taskHave = new Set<string>();
  for (let i = 0; i < taskKeys.length; i += 2000) (await db.crmTask.findMany({ where: { importKey: { in: taskKeys.slice(i, i + 2000) } }, select: { importKey: true } })).forEach((r) => taskHave.add(r.importKey!));
  const now = new Date();
  const taskRows = [];
  let taskSkip = 0;
  for (const t of dump.tasks) {
    if (taskHave.has(`amo:task:${t.id}`)) continue;
    const leadId = leadOf(t.entity_type, t.entity_id);
    const customerId = leadId ? leadCustomer.get(leadId) : undefined;
    if (!dryRun && !customerId) { taskSkip++; continue; }
    const due = unix(t.complete_till) ?? now;
    const assignee = user(t.responsible_user_id) ?? userId;
    taskRows.push({
      importKey: `amo:task:${t.id}`, customerId: customerId ?? "", dealId: t.entity_type === "leads" ? dealOf.get(t.entity_id) ?? null : leadId ? dealOf.get(leadId) ?? null : null,
      kind: TASK_KIND[t.task_type_id ?? 0] ?? "OTHER", text: (t.text || "Vazifa").slice(0, 1000), dueAt: due,
      assigneeId: assignee, createdById: user(t.created_by) ?? assignee,
      doneAt: t.is_completed ? unix(t.updated_at) ?? due : null, doneById: t.is_completed ? assignee : null,
      result: t.result?.text?.slice(0, 2000) || null,
      // Eski vazifalar uchun eslatma yuborilmasin
      remindedAt: t.is_completed || due < now ? now : null, createdAt: unix(t.created_at) ?? due,
    });
  }
  if (!dryRun) for (let i = 0; i < taskRows.length; i += 500) await db.crmTask.createMany({ data: taskRows.slice(i, i + 500), skipDuplicates: true });
  const openT = taskRows.filter((t) => !t.doneAt).length;
  info.push(`Vazifalar: yangi ${taskRows.length} (ochiq ${openT}, bajarilgan ${taskRows.length - openT}), bazada bor: ${taskHave.size}${taskSkip ? `, mijozsiz o'tkazildi: ${taskSkip}` : ""}`);

  // ── 6) Izohlar va qo'ng'iroqlar
  const all: (AmoNote & { etype: string })[] = [
    ...dump.notes.leads.map((n) => ({ ...n, etype: "leads" })),
    ...dump.notes.contacts.map((n) => ({ ...n, etype: "contacts" })),
    ...dump.notes.companies.map((n) => ({ ...n, etype: "companies" })),
  ];
  // «{MERGE} …» — amoCRM'ning birlashtirish yozuvi, izoh emas
  const texts = all.filter((n) => n.note_type === "common" && n.params?.text?.trim() && !n.params.text.startsWith("{MERGE}"));
  const calls = all.filter((n) => (n.note_type === "call_in" || n.note_type === "call_out") && n.params?.uniq);
  const noteKeys = texts.map((n) => `amo:note:${n.etype}:${n.id}`);
  const noteHave = new Set<string>();
  for (let i = 0; i < noteKeys.length; i += 2000) (await db.crmNote.findMany({ where: { importKey: { in: noteKeys.slice(i, i + 2000) } }, select: { importKey: true } })).forEach((r) => noteHave.add(r.importKey!));
  const noteRows = [];
  for (const n of texts) {
    const key = `amo:note:${n.etype}:${n.id}`;
    if (noteHave.has(key)) continue;
    const leadId = leadOf(n.etype, n.entity_id);
    const customerId = leadId ? leadCustomer.get(leadId) : undefined;
    if (!dryRun && !customerId) continue;
    noteRows.push({
      importKey: key, customerId: customerId ?? "", dealId: n.etype === "leads" ? dealOf.get(n.entity_id) ?? null : null,
      userId: user(n.created_by) ?? user(n.responsible_user_id) ?? userId, text: n.params!.text!.trim().slice(0, 4000), createdAt: unix(n.created_at) ?? now,
    });
  }
  if (!dryRun) for (let i = 0; i < noteRows.length; i += 500) await db.crmNote.createMany({ data: noteRows.slice(i, i + 500), skipDuplicates: true });
  info.push(`Izohlar: yangi ${noteRows.length}, bazada bor: ${noteHave.size}`);

  const uniqs = [...new Set(calls.map((n) => n.params!.uniq!))];
  const callHave = new Set<string>();
  for (let i = 0; i < uniqs.length; i += 2000) (await db.crmCall.findMany({ where: { uuid: { in: uniqs.slice(i, i + 2000) } }, select: { uuid: true } })).forEach((r) => callHave.add(r.uuid));
  const callRows = new Map<string, Prisma.CrmCallCreateManyInput>();
  for (const n of calls) {
    const p = n.params!;
    if (callHave.has(p.uniq!) || callRows.has(p.uniq!)) continue;
    const leadId = leadOf(n.etype, n.entity_id);
    const customerId = leadId ? leadCustomer.get(leadId) ?? null : null;
    const dur = Math.max(0, Math.round(Number(p.duration) || 0));
    // amoCRM call_status: 4 — gaplashildi; qolgani (6 javobsiz, 7 band, 3 aloqa yo'q…) — javob bo'lmagan
    const talked = p.call_status === 4 || (p.call_status == null && dur > 0);
    const at = unix(n.created_at) ?? now;
    callRows.set(p.uniq!, {
      uuid: p.uniq!, direction: n.note_type === "call_in" ? (talked ? "IN" : "MISSED") : "OUT",
      phone: normalizePhone(p.phone) ?? p.phone ?? null, userId: user(n.responsible_user_id) ?? user(n.created_by),
      customerId, startedAt: at, durationSec: dur, talkSec: talked ? dur : 0, hangupCause: p.call_result?.slice(0, 200) || null,
      // Import qilingan o'tkazib yuborilganlar Call-markaz navbatiga tushmasin
      handledAt: at,
    });
  }
  if (!dryRun) {
    const rows = [...callRows.values()];
    for (let i = 0; i < rows.length; i += 500) await db.crmCall.createMany({ data: rows.slice(i, i + 500), skipDuplicates: true });
  }
  info.push(`Qo'ng'iroqlar: amoCRM'da ${calls.length}, yangi ${callRows.size}, telefoniya sinxronida allaqachon bor: ${callHave.size}`);

  // ── 7) Bo'sh boshlang'ich voronka — amoCRM voronkalari kelgach chalkashtirmasin
  if (!dryRun && dump.pipelines.length) {
    const seed = await db.crmPipeline.findUnique({ where: { id: "crmpipe_asosiy" }, include: { _count: { select: { deals: true } } } });
    if (seed?.isActive && seed._count.deals === 0) {
      await db.crmPipeline.update({ where: { id: seed.id }, data: { isActive: false } });
      info.push("Bo'sh «Asosiy voronka» nofaol qilindi (amoCRM voronkalari ishlatiladi)");
    }
    await audit(db, userId, "CREATE", "CrmImport", `amo-deals:${dump.domain}`, undefined, { sdelka: dealsNew, vazifa: taskRows.length, izoh: noteRows.length, qongiroq: callRows.size, teg: tagLinks });
  }
  return info;
}
