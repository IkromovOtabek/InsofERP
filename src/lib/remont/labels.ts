import type { RepairStatus } from "@/generated/prisma";

/** Remont vazifasi holatlari — veb sahifa, bot va Google jadval bir xil nomlaydi. Klientda ham ishlatiladi. */
export const REPAIR_STATUS: Record<RepairStatus, { label: string; color: "slate" | "blue" | "amber" | "green" | "red" }> = {
  PLANNED: { label: "Rejada", color: "slate" },
  IN_PROGRESS: { label: "Jarayonda", color: "blue" },
  REVIEW: { label: "Hisobot yuborilgan", color: "amber" },
  DONE: { label: "Bajarildi", color: "green" },
  FAILED: { label: "Bajarilmadi", color: "red" },
  CANCELLED: { label: "Bekor qilingan", color: "slate" },
};
export const OUTCOME_LABEL = { DONE: "Bajarildi", FAILED: "Bajarilmadi" } as const;
