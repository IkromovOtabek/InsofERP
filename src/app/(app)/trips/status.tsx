import { Badge } from "@/components/ui";
import type { TripStatus } from "@/generated/prisma";

export const TRIP_STATUS: Record<TripStatus, { label: string; color: "slate" | "blue" | "amber" | "red" | "green" | "violet" }> = {
  PLANNED: { label: "Ochiq", color: "slate" },
  LOADED: { label: "Ochiq", color: "slate" },
  ON_ROAD: { label: "Ochiq", color: "slate" },
  DELIVERED: { label: "Yakunlandi", color: "green" },
  CANCELLED: { label: "Bekor", color: "red" },
};

export function TripStatusBadge({ status }: { status: TripStatus }) {
  const s = TRIP_STATUS[status];
  return <Badge color={s.color}>{s.label}</Badge>;
}
