import { Badge } from "@/components/ui";

export type ApiState = { active: boolean; revokedAt: Date | null; expiresAt: Date | null; lastUsedAt: Date | null };

export function ApiStatus({ c }: { c: ApiState }) {
  if (c.revokedAt) return <Badge color="slate">Uzilgan</Badge>;
  if (!c.active) return <Badge color="amber">To'xtatilgan</Badge>;
  if (c.expiresAt && c.expiresAt.getTime() <= Date.now()) return <Badge color="red">Muddati tugagan</Badge>;
  return c.lastUsedAt ? <Badge color="green">Ulangan</Badge> : <Badge color="blue">Hali ulanmagan</Badge>;
}
