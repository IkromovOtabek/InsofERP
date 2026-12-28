import { FileSpreadsheet, RefreshCw, Send, ShieldCheck, UsersRound } from "lucide-react";
import { db } from "@/lib/db";
import { requireRoles } from "@/lib/page-guard";
import { dateTime } from "@/lib/format";
import { canDo } from "@/lib/permissions";
import { parsePerms } from "@/lib/perms-parse";
import { OPEN, startedChats } from "@/lib/remont/core";
import { botUsername } from "@/lib/remont/tg";
import { ActionButton } from "@/components/action-button";
import { Badge, Callout, Card, CardHeader, Empty, PageHeader, Table, Td, Th, Tr } from "@/components/ui";
import { syncNow } from "../actions";
import { ContactActions, SheetForm } from "../forms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Remont sozlamasi" };

const CHIEF = [{ key: "manage", label: "administrator" }, { key: "approve", label: "hisobotni ko'radi va qaytaradi" }, { key: "digest", label: "hisobot oladi" }];

export default async function RepairSettingsPage() {
  await requireRoles([], { module: "remont", actions: ["manage"] });
  const [st, bot, staff, users] = await Promise.all([
    db.repairSettings.findUnique({ where: { id: "main" } }), botUsername(),
    db.employee.findMany({
      where: { isActive: true, OR: [{ repairTasks: { some: {} } }, { repairContact: { isNot: null } }] }, orderBy: { fullName: "asc" },
      select: { id: true, fullName: true, position: true, repairContact: { select: { chatId: true } }, user: { select: { telegram: { where: { isBlocked: false }, select: { chatId: true } } } }, _count: { select: { repairTasks: { where: { status: { in: OPEN } } } } } },
    }),
    db.user.findMany({ where: { isActive: true, role: { not: "SUPERADMIN" } }, orderBy: { fullName: "asc" }, select: { id: true, fullName: true, role: true, perms: true, telegram: { where: { isBlocked: false, allowedAt: { not: null } }, select: { chatId: true } } } }),
  ]);
  const chiefs = users.map((u) => ({ ...u, can: CHIEF.filter((c) => canDo({ role: u.role, perms: parsePerms(u.perms) }, "remont", c.key)).map((c) => c.label) })).filter((u) => u.can.length);
  const started = await startedChats([...staff.flatMap((e) => [e.repairContact?.chatId ?? "", ...(e.user?.telegram.map((t) => t.chatId) ?? [])]), ...chiefs.flatMap((u) => u.telegram.map((t) => t.chatId))]);
  return (
    <div>
      <PageHeader title="Remont sozlamasi" back={{ href: "/remont", label: "Remont nazorati" }} />
      {!bot && <Callout tone="warning">Remont boti ulanmagan yoki Telegram javob bermadi. @BotFather'da yangi bot ochib, tokenini serverdagi sozlama fayliga REMONT_BOT_TOKEN nomi bilan yozing.</Callout>}
      <div className="grid items-start gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="Telegram guruh" icon={Send} action={st?.groupChatId ? <Badge color="green">Ulangan</Badge> : <Badge color="amber">Ulanmagan</Badge>} />
          {st?.groupChatId && <p className="mb-3 text-sm font-medium text-slate-900">{st.groupTitle ?? st.groupChatId}</p>}
          <ol className="list-decimal space-y-1.5 pl-5 text-sm text-slate-700">
            <li>Remont botini{bot && <> (<b>@{bot}</b>)</>} «Kunlik remont» guruhiga qo&apos;shing.</li>
            <li>Guruhda <b>/remont_guruh{bot && `@${bot}`}</b> deb yozing. Buni ERP hisobi botga ulangan direktor yoki remont administratori yozadi.</li>
          </ol>
        </Card>
        <Card>
          <CardHeader title="Google jadval" icon={FileSpreadsheet} action={st?.sheetError ? <Badge color="red">Xato</Badge> : st?.sheetSyncedAt ? <Badge color="green">Ishlayapti</Badge> : <Badge color="amber">Ulanmagan</Badge>}
            info="ERP jadvalga yozadi, jadvaldan o'qimaydi: jadvaldagi qo'lda o'zgarish keyingi yangilanishda qayta yoziladi. Qo'shimcha hisob-kitob uchun alohida varaq oching." />
          {st?.sheetError && <Callout tone="danger">{st.sheetError}</Callout>}
          <ol className="mb-4 list-decimal space-y-1.5 pl-5 text-sm text-slate-700">
            <li>Google Cloud&apos;da «Google Sheets API»ni yoqing, xizmat hisobi oching va JSON kalitini yuklab oling.</li>
            <li>Jadvalni {st?.sheetEmail ? <b className="[overflow-wrap:anywhere]">{st.sheetEmail}</b> : "xizmat hisobi manziliga"} «Muharrir» huquqi bilan oching.</li>
          </ol>
          <SheetForm sheetId={st?.sheetId ?? null} email={st?.sheetEmail ?? null} />
          {st?.sheetId && <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-slate-100 pt-4 text-sm text-slate-500"><ActionButton action={syncNow} variant="secondary"><RefreshCw className="size-4" />Hozir yangilash</ActionButton>{st.sheetSyncedAt && <span>Oxirgi: {dateTime(st.sheetSyncedAt)}</span>}</div>}
        </Card>
      </div>
      <Card padded={false} className="mt-5">
        <div className="px-5 pt-5"><CardHeader title="Mas'ul xodimlar" icon={UsersRound} info="Ulanmagan xodimning vazifasi ham guruhga chiqadi: hisobotni guruhdagi istalgan a'zo vazifa xabariga foto yoki video bilan javob qilib beradi, yuborgan odam ismi hisobotda qoladi. Xodim ulansa, uning hisobotini faqat o'zi beradi. Havola bir marta ishlaydi, uni faqat shu xodimga yuboring. ERP botiga ulangan xodimga havola shart emas, u remont botini ochib /start bosadi." /></div>
        <Table>
          <thead><tr><Th>Xodim</Th><Th right>Ochiq vazifa</Th><Th>Bot</Th><Th /></tr></thead>
          <tbody>
            {staff.length === 0 && <Empty text="Vazifa biriktirilgan xodim yo'q" />}
            {staff.map((e) => {
              const own = !!e.repairContact?.chatId;
              const chat = e.repairContact?.chatId ?? e.user?.telegram[0]?.chatId;
              return (
                <Tr key={e.id}>
                  <Td className="font-medium">{e.fullName}<div className="text-xs font-normal text-slate-500">{e.position}</div></Td>
                  <Td right>{e._count.repairTasks}</Td>
                  <Td><LinkState chat={chat} started={started} /></Td>
                  <Td right><ContactActions id={e.id} linked={own} /></Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      </Card>
      <Card padded={false} className="mt-5">
        <div className="px-5 pt-5"><CardHeader title="Bosh mexanik va rahbariyat" icon={ShieldCheck} info="Huquq Ruxsatlar → «Remont nazorati» da beriladi. Ulanish ikki qadam: ERP hisobi ERP botiga ulanadi (telefon raqami bilan), keyin remont boti ochilib /start bosiladi. Ulangan bosh mexanik bo'lmasa, hisobotlar direktorga boradi." /></div>
        <Table>
          <thead><tr><Th>Foydalanuvchi</Th><Th>Huquqi</Th><Th>Bot</Th></tr></thead>
          <tbody>
            {chiefs.map((u) => <Tr key={u.id}><Td className="font-medium">{u.fullName}</Td><Td>{u.can.join(", ")}</Td><Td><LinkState chat={u.telegram.find((t) => started.has(t.chatId))?.chatId ?? u.telegram[0]?.chatId} started={started} /></Td></Tr>)}
          </tbody>
        </Table>
      </Card>
    </div>
  );
}

function LinkState({ chat, started }: { chat?: string | null; started: Set<string> }) {
  if (!chat) return <Badge color="amber">Ulanmagan</Badge>;
  return started.has(chat) ? <Badge color="green">Ulangan</Badge> : <Badge color="blue">Remont botini ochmagan</Badge>;
}
