import { monthDays } from "@/lib/davomat";
import { tripPayByEmployee } from "@/lib/driver-pay";
import { brigadeSheetPay } from "./brigade-sheet";
import type { TabelExtra } from "./tabel-value";

export { tabelBase, type TabelExtra } from "./tabel-value";

/**
 * Tabel va Oylik varaqlaridagi «Hisob» ning tabeldan tashqari qismi — ikkalasi shu bitta manbadan (raqamlar bir xil):
 *   · brigada varag'i ulushi (sdelka, BRU m³, PB) — oy yakuni vedomosti bilan bir hisob (`brigadeSheetPay`, 10 000 ga
 *     yaxlitlangan, brak ulushi alohida); oklad/kunbay a'zoda oklad ustiga qo'shiladi;
 *   · haydovchi haqi — Logistika → Hisob varag'idagi reys va qo'lda haq (oylikka + naqd, `tripPayByEmployee`). U
 *     logistika hisobidan to'lanadi, oy yakuni vedomostiga kirmaydi — soliq undan olinmaydi.
 * Hisob = oklad/kunbay/soatbay + varaq + reys haqi.
 */

export async function tabelExtras(month: string): Promise<Record<string, TabelExtra>> {
  const last = monthDays(month).at(-1)!.iso;
  const [sheet, trip] = await Promise.all([brigadeSheetPay(month, last, { final: true }), tripPayByEmployee(month)]);
  const out: Record<string, TabelExtra> = {};
  const get = (id: string) => (out[id] ??= { sheet: 0, brak: 0, trip: 0, brigades: [], trips: 0 });
  for (const [id, items] of sheet.byEmp) {
    const x = get(id);
    for (const it of items) { x.sheet += it.amount; x.brak += it.brak; if (!x.brigades.includes(it.brigade)) x.brigades.push(it.brigade); }
  }
  for (const [id, t] of trip) { const x = get(id); x.trip = Math.round(t.total); x.trips = t.trips + t.manual; }
  return out;
}
