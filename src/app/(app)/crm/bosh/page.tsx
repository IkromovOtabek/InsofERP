import { redirect } from "next/navigation";

/** Eski manzil: Bosh sahifa endi Sotuv CRM'ning o'zi (`/crm`) */
export default function OldDesk() {
  redirect("/crm");
}
