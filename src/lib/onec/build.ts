import { createHash } from "node:crypto";
import type { OneCOp, OneCStatus } from "@/generated/prisma";
import { BANK_ACCOUNT, accKey, type OneCFacts, type OneCPayload } from "./labels";

/** Sof mantiq (bazasiz): xesh, moslash va qator holati. Bazadan o'qish/yozish — `sync.ts`. */

export type MapRow = { key: string; account: string; name: string | null; needParty: boolean };

const sha = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 32);

/**
 * Hujjatning mazmuni o'zgardimi — shu bilan bilinadi. Nomlar (hisob, manba, mijoz) va INN kirmaydi: mijoz nomi tuzatilsa
 * yoki moslash o'zgarsa, 1C dagi eski hujjatlar qayta yuborilmasin.
 */
export const factHash = (f: OneCFacts) =>
  sha([f.date, f.amount, f.income, f.accountId, f.ruleKey ?? f.ruleName, f.party ? `${f.party.type}:${f.party.id}` : f.partyText, f.note]);

/** Moslashdan keyin tayyor hujjat yoki nima yetishmayotgani (o'zbekcha, ro'yxatda shunday ko'rinadi). */
export function resolvePayload(f: OneCFacts, maps: Map<string, MapRow>, erpId: string): { payload: OneCPayload | null; problems: string[] } {
  const problems: string[] = [];
  const bank = maps.get(accKey(f.accountId));
  if (!bank?.name) problems.push(`«${f.accountName}» hisob raqami moslanmagan`);
  // Sub manbaning o'z moslashi bo'lmasa — manbaniki
  const rule = (f.ruleKey ? maps.get(f.ruleKey) : undefined) ?? (f.parentKey ? maps.get(f.parentKey) : undefined);
  if (!f.ruleKey) problems.push(`«${f.ruleName}» manbasi kategoriyalar ro'yxatida yo'q`);
  else if (!rule) problems.push(`«${f.ruleName}» manbasi moslanmagan`);
  if (rule?.needParty) {
    if (!f.party) problems.push("Mijoz yoki yetkazuvchi tanlanmagan");
    else if (!f.party.inn) problems.push(`${f.party.name}: INN yo'q`);
  }
  if (problems.length || !bank?.name || !rule) return { payload: null, problems };
  return {
    problems,
    payload: {
      doc: f.income ? "RECEIPT" : "WRITEOFF", date: f.date, amount: f.amount,
      bank: { account: bank.account || BANK_ACCOUNT, number: bank.name },
      corr: { account: rule.account, article: rule.name },
      party: f.party ? { name: f.party.name, inn: f.party.inn } : f.partyText ? { name: f.partyText, inn: null } : null,
      purpose: f.note, erpId,
    },
  };
}

export type DocState = { status: OneCStatus; op: OneCOp; factHash: string; sentHash: string | null };
export type NextState = { status: OneCStatus; op: OneCOp; sentHash: string | null };

/**
 * Qatorning keyingi holati. `src` null — ERP'da bekor qilingan, o'chirilgan yoki bankdan kassaga ko'chirilgan.
 * Natija null — navbatdan olib tashlanadi (1C ga hech qachon bormagan).
 */
export function nextState(cur: DocState | null, src: { hash: string; blocked: boolean } | null): NextState | null {
  if (!src) {
    if (!cur?.sentHash) return null;
    return cur.op === "CANCEL" ? cur : { status: "READY", op: "CANCEL", sentHash: cur.sentHash };
  }
  const queue: OneCStatus = src.blocked ? "BLOCKED" : "READY";
  if (!cur) return { status: queue, op: "CREATE", sentHash: null };
  if (cur.status === "SKIPPED") return { status: "SKIPPED", op: "CREATE", sentHash: null };
  // 1C da bekor qilingan, ERP'da esa qaytdi — yangi hujjat bo'lib ketadi
  if (cur.op === "CANCEL" && cur.status === "SENT") return { status: queue, op: "CREATE", sentHash: null };
  if (cur.sentHash && cur.sentHash === src.hash) return { status: "SENT", op: cur.op === "CANCEL" ? "CREATE" : cur.op, sentHash: cur.sentHash };
  const op: OneCOp = cur.sentHash ? "UPDATE" : "CREATE";
  // 1C rad etgan hujjat mazmuni o'zgarmaguncha xatoda turadi
  if (cur.status === "ERROR" && !src.blocked && cur.factHash === src.hash) return { status: "ERROR", op, sentHash: cur.sentHash };
  return { status: queue, op, sentHash: cur.sentHash };
}

export const stateSig = (v: unknown) => sha(v);
