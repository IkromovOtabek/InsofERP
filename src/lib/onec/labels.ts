import type { OneCOp, OneCStatus } from "@/generated/prisma";

/** 1C navbati yorliqlari va moslash kalitlari — server ham, klient ham ishlatadi (baza importi yo'q). */
export const ONEC_STATUS_LABEL: Record<OneCStatus, string> = {
  BLOCKED: "To'ldirish kerak", READY: "Navbatda", SENT: "1C da bor", ERROR: "Xato", SKIPPED: "Chetga qo'yilgan",
};
export const ONEC_OP_LABEL: Record<OneCOp, string> = { CREATE: "Yangi", UPDATE: "O'zgargan", CANCEL: "Bekor qilingan" };

export const PAY_KEY = "pay";
export const TRANSFER_KEY = "transfer";
export const accKey = (cashAccountId: string) => `acc:${cashAccountId}`;
export const catKey = (cashCategoryId: string) => `cat:${cashCategoryId}`;
/** Bank hisobining 1C dagi odatiy hisobi. */
export const BANK_ACCOUNT = "5110";

/** 1C hisob kodi: 5110, 6010, 9420, 6410.1 */
export const ONEC_ACCOUNT_RE = /^\d{4}(\.\d{1,3}){0,2}$/;

/** ERP'dagi holat — ro'yxatda ko'rsatiladi va xesh shundan olinadi. */
export type OneCFacts = {
  date: string; amount: string; income: boolean;
  accountId: string; accountName: string;
  /** Moslash kaliti va odam o'qiydigan nomi; daraxtda topilmasa kalit null */
  ruleKey: string | null; parentKey: string | null; ruleName: string;
  party: { type: "customer" | "supplier"; id: string; name: string; inn: string | null } | null;
  /** Kontragent kartasi bo'lmagan yozuvdagi erkin nom (xodim, soliq idorasi…) */
  partyText: string | null;
  note: string | null;
};

/** 1C ga ketadigan hujjat: kirim — «Поступление на расчётный счёт», chiqim — «Списание с расчётного счёта». */
export type OneCPayload = {
  doc: "RECEIPT" | "WRITEOFF"; date: string; amount: string;
  bank: { account: string; number: string };
  corr: { account: string; article: string | null };
  party: { name: string; inn: string | null } | null;
  purpose: string | null;
  /** ERP'dagi manba — 1C da takror ochilmasligi uchun hujjat izohiga yoziladi */
  erpId: string;
};

/** Bazadagi `payload`: bo'sh obyekt — hali tayyor emas (moslash yoki INN yetishmaydi). */
export const onecPayload = (v: unknown): OneCPayload | null => (v && typeof v === "object" && "bank" in v ? (v as OneCPayload) : null);
