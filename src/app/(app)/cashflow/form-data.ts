"use server";

import { db } from "@/lib/db";
import { requireAction } from "@/lib/auth";
import { canDo } from "@/lib/permissions";
import { accountBalances } from "@/lib/payments";
import { unpaidReceipts } from "@/lib/receipt-payables";
import { categoryOptions } from "@/lib/fin-report/categories";
import { cashVehicleOptions } from "@/lib/cash-entry";
import { isoDate, money } from "@/lib/format";

const activeAccounts = () => db.cashAccount.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true, type: true } });

/** «Kirim / Chiqim» oynasi ro'yxatlari — tugma bosilganda o'qiladi (Kassa / bank sahifasi og'irlashmasin). Tarkibi `/cashflow` formasi bilan bir xil. */
export async function loadTxForm() {
  const s = await requireAction("cashflow", "create");
  const [accounts, suppliers, customers, unpaid, incomeCats, expenseCats, projects, loans, system, employees, brigades, teams, fleet] = await Promise.all([
    activeAccounts(),
    db.supplier.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.customer.findMany({ where: { isActive: true, isInternal: false }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    unpaidReceipts(),
    categoryOptions("INCOME"),
    categoryOptions("EXPENSE"),
    db.project.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.loan.findMany({ where: { cancelledAt: null, closedAt: null }, orderBy: { name: "asc" }, select: { id: true, name: true, kind: true } }),
    db.cashCategory.findMany({ where: { isSystem: true }, select: { name: true } }),
    db.employee.findMany({ where: { isActive: true, firedAt: null }, orderBy: { fullName: "asc" }, select: { id: true, fullName: true, position: true } }),
    db.brigade.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    db.team.findMany({ where: { isActive: true }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    cashVehicleOptions(),
  ]);
  return {
    accounts, suppliers, customers, incomeCats, expenseCats, projects, loans,
    canPerekit: canDo(s, "cashflow", "transfer"), canAdd: true,
    canEditCat: canDo(s, "cashflow", "edit") || canDo(s, "moliya", "categories"),
    canDeleteCat: canDo(s, "cashflow", "delete") || canDo(s, "moliya", "categories"),
    lockedCats: system.map((c) => c.name),
    clientToken: crypto.randomUUID(),
    receipts: unpaid.map((r) => ({ id: r.id, supplierId: r.supplierId, label: `${r.docNo} · ${r.supplier} · qolgan ${money(r.left)}` })),
    staff: { employees: employees.map((x) => ({ id: x.id, name: `${x.fullName} · ${x.position}` })), brigades, teams, month: isoDate(new Date()).slice(0, 7) },
    vehicles: fleet.vehicles, transportCats: fleet.transportCats,
  };
}

/** «Perekit» oynasi: faol hisoblar hozirgi qoldig'i bilan. */
export async function loadTransferForm() {
  await requireAction("cashflow", "transfer");
  const [accounts, balance] = await Promise.all([activeAccounts(), accountBalances()]);
  return { accounts: accounts.map((a) => ({ ...a, balance: balance.get(a.id) ?? 0 })), clientToken: crypto.randomUUID() };
}
