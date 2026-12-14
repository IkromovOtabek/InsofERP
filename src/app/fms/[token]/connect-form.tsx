"use client";

import { useActionState } from "react";
import { CircleCheck, KeyRound, Satellite } from "lucide-react";
import { qrBtnDark, qrCard, qrMuted } from "@/components/qr-screen";
import { connectFms, type ConnectState } from "./actions";

const inputCls = "h-12 w-full rounded-[12px] border-[1.5px] border-[#e2e8f0] bg-[#ffffff] px-3.5 text-[16px] text-[#0f172b] outline-none focus:border-[#155dfc]";
const labelCls = "flex flex-col gap-1.5 text-[13px] font-bold text-[#314158]";

export function FmsConnectForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState<ConnectState, FormData>(connectFms.bind(null, token), undefined);

  if (state?.ok) {
    return (
      <section className={`${qrCard} flex flex-col gap-3`}>
        <div className="flex items-center gap-2.5 text-[#007a55]"><CircleCheck size={24} aria-hidden /><span className="text-[17px] font-extrabold">Ulandi!</span></div>
        <p className="text-[14px] leading-[20px] text-[#314158]">Quyidagi qurilmalar logistika xaritasiga qo&apos;shildi. Endi hech narsa qilish shart emas — sahifani yopishingiz mumkin.</p>
        <ul className="flex flex-col gap-2">
          {state.devices?.map((d) => (
            <li key={d.imei} className="flex items-center gap-2.5 rounded-[12px] bg-[#f1f5f9] px-3 py-2.5">
              <Satellite size={18} className="shrink-0 text-[#155dfc]" aria-hidden />
              <div className="flex min-w-0 flex-col"><span className="truncate text-[14px] font-bold">{d.name}</span><span className={qrMuted}>{d.plate ?? `IMEI ${d.imei}`}</span></div>
            </li>
          ))}
        </ul>
      </section>
    );
  }

  return (
    <>
      <form key={JSON.stringify(state?.values ?? {})} action={action} className={`${qrCard} flex flex-col gap-4`}>
        <label className={labelCls}>Ism va familiya<input name="personName" defaultValue={state?.values?.personName} required autoComplete="name" className={inputCls} placeholder="Masalan: Aliyev Vali" /></label>
        <label className={labelCls}>Telefon<input name="phone" defaultValue={state?.values?.phone} type="tel" inputMode="tel" autoComplete="tel" className={inputCls} placeholder="+998 90 123 45 67" /></label>
        <label className={labelCls}>FMS API kaliti<input name="apiKey" defaultValue={state?.values?.apiKey} required autoComplete="off" autoCapitalize="off" spellCheck={false} className={`${inputCls} font-mono`} placeholder="FMS kabinetidan nusxalang" /></label>
        {state?.error && <p className="rounded-[12px] bg-[#fef2f2] px-3 py-2.5 text-[13px] font-semibold text-[#c10007]">{state.error}</p>}
        <button type="submit" disabled={pending} className={`${qrBtnDark} border-0 disabled:opacity-60`}>{pending ? "Tekshirilmoqda…" : "Ulash"}</button>
      </form>

      <section className={`${qrCard} flex flex-col gap-2.5`}>
        <div className="flex items-center gap-2 text-[14px] font-extrabold"><KeyRound size={18} className="text-[#f59e0b]" aria-hidden />API kalitni qayerdan olaman?</div>
        <ol className="list-decimal space-y-1.5 pl-5 text-[13px] leading-[19px] text-[#314158]">
          <li><b>gps2.fms.uz</b> saytiga o&apos;z login va parolingiz bilan kiring.</li>
          <li><b>Sozlamalar</b> bo&apos;limini oching va <b>API</b> qismini toping.</li>
          <li>API&apos;ni yoqing va <b>API kalit</b>ni nusxalab, yuqoridagi maydonga qo&apos;ying.</li>
          <li>API qismi ko&apos;rinmasa — FMS operatoriga qo&apos;ng&apos;iroq qilib, API&apos;ni yoqib berishni so&apos;rang.</li>
        </ol>
        <p className={qrMuted}>FMS parolingiz so&apos;ralmaydi. Kalit faqat GPS joylashuvini o&apos;qish uchun ishlatiladi va shifrlangan holda saqlanadi.</p>
      </section>
    </>
  );
}
