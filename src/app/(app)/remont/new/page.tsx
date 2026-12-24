import { requireRoles } from "@/lib/page-guard";
import { tashkentIso } from "@/lib/remont/core";
import { Card, PageHeader } from "@/components/ui";
import { TaskForm } from "../forms";
import { taskOptions } from "../options";

export const metadata = { title: "Yangi remont vazifasi" };

export default async function NewRepairTask() {
  await requireRoles([], { module: "remont", actions: ["manage"] });
  return (
    <div>
      <PageHeader title="Yangi remont vazifasi" back={{ href: "/remont", label: "Remont nazorati" }} info="Bugungi sana bilan qo'shilgan vazifa 08:00 dan keyin bo'lsa, guruhga bir daqiqa ichida chiqadi." />
      <Card><TaskForm {...await taskOptions()} defaultDate={tashkentIso()} /></Card>
    </div>
  );
}
