import { db } from "@/lib/db";
import { requireRoles, requireExcelImportPage } from "@/lib/page-guard";
import { Callout, Card, Field, PageHeader, Select } from "@/components/ui";
import { ExcelImport } from "@/components/excel-import";
import { dateRu } from "@/lib/format";
import { categoryOptions } from "@/lib/fin-report/categories";
import { PEREKIT_CATEGORY, SALES_CATEGORY } from "@/lib/cash-categories";
import { matchKey } from "@/lib/excel";
import { SALES_MANBA } from "@/lib/cash-import";
import { canDo } from "@/lib/permissions";
import { importCashJournalFromExcel } from "../actions";
import { RecentImports } from "./recent";

/** Hisob nomining o'zagi va jadvaldagi ko'rinishlari: «Hamkor Bank» → hamkor, hamkor mchj, hamkor bank, hamkor aj (`matchKey` ko'rinishida). */
const aliasesOf = (name: string) => {
  const core = matchKey(name.replace(/\b(bank|банк|mchj|мчж|aj|аж|atb|атб)\b/gi, ""));
  return core && core !== matchKey(name) ? ["", "bank", "mcxj", "aj", "atb"].map((x) => core + x) : [];
};

/**
 * Kassa / bank → «Excel orqali qo'shish»: Kassa jurnali ustunlaridagi fayl (Sana, Hisob, Kirim, Chiqim, Manba, Sub manba,
 * Kontragent, Izoh) — har qator Kirim-Chiqim formasidagi kabi qo'lda kirim yoki chiqim bo'lib yoziladi (`lib/cash-import.ts`).
 * Hisob va Manba qiymatlari tizimdagi hisob / kategoriyaga moslanadi.
 */
export default async function CashJournalImport() {
  const s = await requireRoles(["CASHIER", "ACCOUNTING", "FINANCE"], { module: "payments", actions: ["import"] });
  await requireExcelImportPage("payments", "kassa"); // Excel orqali qo'shish — oyna ruxsati
  const [accounts, incomeCats, expenseCats] = await Promise.all([
    db.cashAccount.findMany({ where: { isActive: true }, orderBy: [{ type: "asc" }, { name: "asc" }], select: { id: true, name: true, type: true } }),
    categoryOptions("INCOME"),
    categoryOptions("EXPENSE"),
  ]);
  const kind = (t: string) => (t === "CASH" ? "naqd" : "bank");
  // Namuna qatori — korxonaning o'z kategoriyalaridan (sub manbasi bor chiqim manbasi)
  const exCat = expenseCats.find((c) => c.subs.length && !c.needs) ?? expenseCats.find((c) => !c.needs);
  const exAcc = accounts.find((a) => a.type === "CASH") ?? accounts[0];

  return (
    <div>
      <PageHeader
        back={{ href: "/payments?tab=kassa", label: "Kassa / bank" }}
        title="Excel orqali qo'shish"
        info={<>
          <p>Kassa jurnali ustunlaridagi faylni yuklang: Sana, Hisob, Kirim, Chiqim, Manba, Sub manba, Kontragent, Izoh. Har qator kirim yoki chiqim bo&apos;lib Kassa jurnaliga tushadi.</p>
          <p>Har qatorda Kirim yoki Chiqim summasidan bittasi to&apos;ldiriladi. Kassa jurnalida bor qator (kun, hisob, summa, manba bir xil) qayta yozilmaydi —
            jurnalning o&apos;zidan yuklab olingan faylni ham yuklash mumkin. Kredit va loyiha manbalari Kirim-Chiqim formasida kiritiladi.</p>
          <p>Tizimda yo&apos;q manba qator turi bilan yangi manba bo&apos;lib qo&apos;shiladi (PNL qatorini keyin Moliya → Kategoriyalarda tuzating).
            Tizimda yo&apos;q sub manba o&apos;sha manba ostiga yangi bo&apos;lib qo&apos;shiladi (nomi boshqa manbada band bo&apos;lsa — «Nom (Manba)»).</p>
          <p>Naqd kassa minusga tushsa yoki biror qatorda xato bo&apos;lsa hech narsa yozilmaydi. Noto&apos;g&apos;ri yozuv Kirim-Chiqim jadvalida sabab bilan bekor qilinadi,
            butun fayl noto&apos;g&apos;ri bo&apos;lsa — pastdagi «Oxirgi importlar»dan qaytariladi.</p>
        </>}
      />
      <Card className="max-w-6xl">
        {accounts.length === 0 ? (
          <Callout tone="warning" title="Kassa/hisob yo'q">
            Avval Sozlamalar → «Kassa va hisoblar» bo&apos;limida kamida bitta kassa yoki bank hisobini oching.
          </Callout>
        ) : (
          <ExcelImport
            action={importCashJournalFromExcel}
            submitLabel="Kassa jurnaliga qo'shish"
            templateName="kassa-jurnali-namuna"
            example={{
              date: dateRu(new Date()), account: exAcc.name, inc: "", exp: 250000,
              manba: exCat?.name ?? "", sub: exCat?.subs[0] ?? "", who: "Nomi / F.I.O.", note: "Nima uchun",
            }}
            fields={[
              { key: "date", label: "Sana", required: true, synonyms: ["sana", "сана", "дата", "date", "число"] },
              {
                key: "account", label: "Hisob", hint: "bo'sh bo'lsa — pastda tanlangan hisob", synonyms: ["hisob", "ҳисоб", "хисоб", "счёт", "счет", "касса", "kassa", "account"],
                valueMap: {
                  // «"Hamkor" MCHJ», «Hamkor bank» → Hamkor Bank: nomning o'zagi bo'yicha taxmin
                  options: accounts.map((a) => ({ value: a.name, label: `${a.name} (${kind(a.type)})`, aliases: aliasesOf(a.name) })),
                  newLabel: "Topilmadi",
                  note: "Fayldagi hisob nomi tizimdagi kassa / bank hisobiga moslanadi. Moslanmagan nom bilan import to'xtaydi.",
                },
              },
              { key: "inc", label: "Kirim", hint: "so'm; kirim bo'lsa", synonyms: ["kirim", "кирим", "приход", "поступ", "доход", "income"] },
              { key: "exp", label: "Chiqim", hint: "so'm; chiqim bo'lsa", synonyms: ["chiqim", "чиқим", "чиким", "расход", "выдач", "expense"] },
              {
                key: "manba", label: "Manba", required: true, hint: "kategoriya", synonyms: ["manba", "манба", "kategoriya", "категор", "статья", "источник"],
                valueMap: {
                  options: [
                    ...incomeCats.map((c) => ({ value: c.name, label: c.name, group: "Kirim manbalari" })),
                    ...expenseCats.map((c) => ({ value: c.name, label: c.name, group: "Chiqim manbalari" })),
                  ],
                  newLabel: "Nomidan aniqlanadi",
                  note: `Manba tizimdagi kategoriyaga moslanadi, tizimda yo'q manba yangi bo'lib qo'shiladi. Tizimda yo'q sub manba o'sha manba ostiga yangi bo'lib qo'shiladi. «${SALES_MANBA}» — To'lovlarda bo'lsa o'tkaziladi, bo'lmasa «${SALES_CATEGORY}» kirimi bo'lib yoziladi («Mijoz» ustuni to'ldirilsa — shu mijoz qarzidan ayiriladi; mijozi topilmagani «Bog'lanmagan to'lovlar»ga tushadi). «${PEREKIT_CATEGORY}» / «99999-Xisob raqam almashinuvi» — bir xil summali juft qator (bir hisobdan chiqim, boshqasiga kirim; o'sha kuni yoki ±1 kun) o'tkazma hujjati bo'ladi.`,
                },
              },
              { key: "sub", label: "Sub manba", hint: "yo'q bo'lsa manbaga qo'shiladi", synonyms: ["sub manba", "sub", "подкатег", "подстат"] },
              { key: "who", label: "Kontragent", hint: "kimdan / kimga", synonyms: ["kontragent", "контрагент", "kimdan", "kimga", "кимдан", "кимга", "получател", "плательщ"] },
              { key: "customer", label: "Mijoz (qarziga)", hint: "bo'sh — Kontragentdagi telefon yoki nom mijozga mos kelsa o'zi bog'lanadi", synonyms: ["mijoz", "мижоз", "клиент", "qarzdor", "қарздор", "должник"] },
              { key: "supplier", label: "Yetkazuvchi", hint: "bo'sh — Kontragent nomi yetkazuvchiga mos kelsa o'zi bog'lanadi", synonyms: ["yetkazuvchi", "етказувчи", "ta'minotchi", "taminotchi", "таъминотчи", "поставщик"] },
              { key: "vehicle", label: "Mashina", hint: "davlat raqami; faqat transport chiqimida", synonyms: ["mashina", "машина", "moshina", "texnika", "техника", "davlat raqami", "госномер", "гос номер", "авто"] },
              { key: "note", label: "Izoh", synonyms: ["izoh", "изох", "изоҳ", "примеч", "коммент", "назначен", "note"] },
            ]}
          >
            <Field label="Hisob ustuni bo'sh qatorlar qaysi hisobga *" className="max-w-sm">
              <Select name="cashAccountId" defaultValue={exAcc.id} required>
                {accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({kind(a.type)})</option>)}
              </Select>
            </Field>
          </ExcelImport>
        )}
      </Card>
      <RecentImports userId={s.userId} canAny={canDo(s, "cashflow", "delete")} />
    </div>
  );
}
