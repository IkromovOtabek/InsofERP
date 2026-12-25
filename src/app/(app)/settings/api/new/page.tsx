import { PageHeader } from "@/components/ui";
import { requireRoles } from "@/lib/page-guard";
import { CreateForm } from "../forms";

export default async function NewApiClientPage() {
  await requireRoles(["DIRECTOR"]);
  return (
    <div>
      <PageHeader title="Yangi API ulanish" back={{ href: "/settings/api", label: "API ulanishlar" }} />
      <CreateForm />
    </div>
  );
}
