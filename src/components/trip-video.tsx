import { Cctv } from "lucide-react";
import { db } from "@/lib/db";
import type { Session } from "@/lib/auth";
import { canWatch, visibleCameras } from "@/lib/kamera/access";
import { Card, CardHeader } from "@/components/ui";
import { TripVideoButtons } from "@/app/(app)/kameralar/trip-buttons";

/**
 * Reys / TTN kartasida: yuklash va darvoza kameralarining shu paytdagi yozuvi (registratordan, `api/kamera/[id]/oqim?vaqt=`).
 * Kamera ko'rish huquqi yo'q xodimga yoki kamera biriktirilmagan bo'lsa hech narsa chiqmaydi.
 */
export async function TripVideo({ session, bruId, bruName, loadedAt, leftAt }: { session: Session; bruId?: string | null; bruName?: string | null; loadedAt: Date; leftAt: Date }) {
  if (!canWatch(session)) return null;
  const cams = (await visibleCameras(session)).filter((c) => c.place);
  if (!cams.length) return null;
  const bru = bruId ?? (bruName ? (await db.brigade.findFirst({ where: { isBru: true, name: { equals: bruName.trim(), mode: "insensitive" } }, select: { id: true } }))?.id : null) ?? null;
  const loading = cams.filter((c) => c.place === "LOADING");
  const own = bru ? loading.filter((c) => c.bruId === bru) : [];
  const pick = (list: typeof cams) => list.map((c) => ({ id: c.id, name: c.name || c.sourceName }));
  const spots = [
    // Shu BRU ning kamerasi bo'lsa faqat o'sha; bo'lmasa BRU ga biriktirilmagan yuklash kameralari
    { label: "Yuklash", at: loadedAt.getTime(), cams: pick(own.length ? own : loading.filter((c) => !c.bruId)) },
    { label: "Darvoza", at: leftAt.getTime(), cams: pick(cams.filter((c) => c.place === "GATE")) },
  ].filter((x) => x.cams.length);
  if (!spots.length) return null;
  return (
    <Card className="mt-5">
      <CardHeader title="Reys videosi" icon={Cctv} info="Yozuv zavoddagi registratordan olinadi va u yerda saqlangan kunlar davomida ochiladi. Vaqt hujjat yozilgan paytdan olinadi: mashina oldinroq yoki keyinroq chiqqan bo'lsa, vaqtni suring." />
      <TripVideoButtons spots={spots} />
    </Card>
  );
}
