/**
 * Nazorat agenti savollari (Otabek, 2026-12-28): savol — bitta qisqa jumla, javob — faqat tugma. Klientda ham ishlatiladi (baza importi yo'q).
 * `closes` — «xato emas»: farq yopiladi va qiymatlar o'zgarmaguncha qayta so'ralmaydi. Qolgan javoblarda farq hujjat tuzatilguncha ochiq turadi.
 * `fix` — javobdan keyin qaysi hujjat ochiladi: "a" — `href`, "b" — `hrefB`.
 */
export type IssueAnswer = { key: string; label: string; closes?: boolean; fix?: "a" | "b" };
export type IssueKind = "ttn_farq" | "ttn_yoq" | "tolov" | "kirim_narx" | "kirim_takror" | "sklad";
export type IssueRule = "ttn" | "tolov" | "kirim_narx" | "kirim_takror" | "sklad";

export const RULE_LABEL: Record<IssueRule, string> = {
  ttn: "TTN va realizatsiya", tolov: "Mijozsiz to'lov", kirim_narx: "Kirim narxi", kirim_takror: "Takror kirim", sklad: "Sklad",
};
export const ISSUE_RULES = Object.keys(RULE_LABEL) as IssueRule[];

export const KINDS: Record<IssueKind, { question: string; columns?: [string, string]; answers: IssueAnswer[] }> = {
  ttn_farq: {
    question: "Qaysi biri to'g'ri?", columns: ["TTN", "Realizatsiya"],
    answers: [{ key: "ttn", label: "TTN", fix: "b" }, { key: "real", label: "Realizatsiya", fix: "a" }, { key: "ok", label: "Xato emas", closes: true }],
  },
  ttn_yoq: {
    question: "Bu yuk ketganmi?",
    answers: [{ key: "ha", label: "Ha, ketgan", fix: "a" }, { key: "yoq", label: "Yo'q, bekor", fix: "a" }],
  },
  tolov: {
    question: "Mijozi bormi?",
    answers: [{ key: "ha", label: "Ha, tanlayman", fix: "a" }, { key: "ok", label: "Yo'q, mijozsiz", closes: true }],
  },
  kirim_narx: {
    question: "Narx to'g'rimi?",
    answers: [{ key: "ok", label: "Ha", closes: true }, { key: "xato", label: "Yo'q, xato", fix: "a" }],
  },
  kirim_takror: {
    question: "Ikki marta kiritilganmi?", columns: ["1-kirim", "2-kirim"],
    answers: [{ key: "ha", label: "Ha, takror", fix: "b" }, { key: "ok", label: "Yo'q, alohida", closes: true }],
  },
  // Dastur xatosi belgisi: faqat direktorga, javobi yo'q — hujjat ochiladi
  sklad: { question: "Sklad mos emas", columns: ["Hujjat", "Sklad"], answers: [] },
};

export const kindOf = (k: string) => (Object.hasOwn(KINDS, k) ? KINDS[k as IssueKind] : undefined);
export const answerOf = (kind: string, key: string | null | undefined) => kindOf(kind)?.answers.find((a) => a.key === key);

export type IssueDiff = { field: string; a: string; b?: string };
