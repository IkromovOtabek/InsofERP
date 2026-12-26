// Lavozim login shabloni va ruxsat shablonlari — direktor ishchi lavozimga asosiy bo'lim + modul ruxsatlarini beradi:
//  · Excel importidagi «+ Yangi lavozim…» (createPositionInline): kadr — oddiy, direktor — tizimga kiradigan;
//  · savePositionTemplate: faqat direktor, DIRECTOR rolini bermaydi, shu lavozimdagi loginlarga qo'llanadi;
//  · shu lavozimga ochilgan login (createEmployee / grantLogin) shablondagi rol va ruxsat bilan ochiladi;
//  · mobil ilova (/api/mobile/auth/login) — rol va ruxsat ishlaydi; ruxsat o'zgarishi qayta kirishsiz, rol o'zgarishi — sessiya tugaydi;
//  · Ruxsatlar → bir nechta xodimga birdan: shablon / matritsa, direktor o'tkazib yuboriladi, har xodimga audit;
//  · tugma (oyna) ruxsati: `@kirim` — faqat shu oyna ochiq, qolganlari sahifa, menyu va rol sahifasida yopiq.
// Ishga tushirish: npx tsx scripts/qa/login-templates.mts  (QA_BASE, QA_DATABASE_URL — README.md)
// @ts-expect-error — .mjs yordamchilari (tipsiz)
import { Client, fd, check, summary, BASE } from "./client.mjs";
// @ts-expect-error — .mjs yordamchilari (tipsiz)
import { q1, exec, lit } from "./db.mjs";
import { catalogProblems } from "../../src/lib/perm-buttons";
import { navFor } from "../../src/lib/nav";

const T = Date.now().toString(36).slice(-5);
const PASS = "QaParol2026";
const dir = new Client("direktor"), kadr = new Client("kadr");
await Promise.all([dir.login("test.direktor"), kadr.login("test.kadr")]);
const n = (sql: string) => Number(q1(`select count(*)::int as n from (${sql}) x`).n);
const userOf = (login: string) => q1(`select id, role, perms, "sessionVersion" as sv from "User" where login=${lit(login)}`);

let ipSeq = 0;
async function mobile(method: string, path: string, token?: string, body?: unknown) {
  const headers: Record<string, string> = { "x-forwarded-for": `10.88.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}` };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers["content-type"] = "application/json";
  const r = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
}

const inline = (c: typeof dir, name: string, loginRole?: string) =>
  c.action("otdel-kadr/actions#createPositionInline", [{ name, loginRole: loginRole ?? null }], "/otdel-kadr/import");
const saveTpl = (c: typeof dir, id: string, form: Record<string, unknown>) =>
  c.action("otdel-kadr/actions#savePositionTemplate", [id, undefined, fd(form)], "/otdel-kadr?tab=lavozimlar");

// ───────── 1. «+ Yangi lavozim…» (import ichida) ─────────
console.log("\n1. Lavozimni import sahifasidan ochish");
const pos = `Laborant LT ${T}`, plain = `Yordamchi LT ${T}`;
let r = await inline(kadr, pos, "PRODUCTION");
check("1.1 kadr tizimga kiradigan lavozim ocholmaydi", /faqat direktor/.test(r.result?.error ?? ""), r.result ?? r.status);
r = await inline(kadr, plain);
check("1.2 kadr oddiy ishchi lavozim ochadi", r.result?.ok === true && r.result.name === plain && !r.result.loginRole, r.result ?? r.status);
r = await inline(kadr, plain.toUpperCase());
check("1.3 bir xil nom (katta-kichik harf farqi bilan) — xato", /allaqachon bor/.test(r.result?.error ?? ""), r.result);
r = await inline(dir, "Sotuv", "SALES");
check("1.4 bo'lim lavozimi nomi bilan ochilmaydi", /bo'lim lavozimi/.test(r.result?.error ?? ""), r.result);
r = await inline(dir, `Boss LT ${T}`, "DIRECTOR");
check("1.5 DIRECTOR rolini shablon bilan berib bo'lmaydi", /Asosiy bo'limni tanlang/.test(r.result?.error ?? ""), r.result);
r = await inline(dir, pos, "PRODUCTION");
const wp = q1(`select id, "loginRole", department from "WorkPosition" where name=${lit(pos)}`);
check("1.6 direktor tizimga kiradigan lavozim ochdi (loginRole, bo'lim tuzilmada)", r.result?.ok === true && wp?.loginRole === "PRODUCTION" && wp?.department === "PRODUCTION", [r.result, wp]);
check("1.7 AuditLog: lavozim yaratildi", n(`select id from "AuditLog" where entity='WorkPosition' and action='CREATE' and after->>'name'=${lit(pos)}`) === 1);

// ───────── 2. Login shabloni (faqat direktor) ─────────
console.log("\n2. Login shabloni");
const tplForm = { login: "on", loginRole: "PRODUCTION", "perm.production": "none", "perm.orders": "custom", "act.orders": ["create", "nope"] };
r = await saveTpl(kadr, wp.id, tplForm);
check("2.1 kadr shablonni saqlay olmaydi", /faqat direktor/.test(r.result?.error ?? ""), r.result ?? r.status);
r = await saveTpl(dir, wp.id, { ...tplForm, loginRole: "DIRECTOR" });
check("2.2 DIRECTOR — asosiy bo'lim bo'la olmaydi", /Asosiy bo'limni tanlang/.test(r.result?.error ?? ""), r.result);
r = await saveTpl(dir, wp.id, tplForm);
const wp2 = q1(`select "loginRole", perms from "WorkPosition" where id=${lit(wp.id)}`);
check("2.3 shablon saqlandi (katalogda yo'q amal tashlandi)", r.result?.ok === true && wp2.loginRole === "PRODUCTION"
  && JSON.stringify(wp2.perms) === JSON.stringify({ orders: ["create"], production: "none" }), [r.result, wp2]);

// ───────── 3. Shu lavozimga login ochish ─────────
console.log("\n3. Login shablon bilan ochiladi");
const l1 = `lt1${T}`.toLowerCase(), l2 = `lt2${T}`.toLowerCase(), l3 = `lt3${T}`.toLowerCase();
r = await kadr.action("employees/actions#createEmployee", [undefined, fd({ fullName: `LT Birinchi ${T}`, position: pos, role: "PRODUCTION", login: l1, password: PASS })], "/employees");
let u1 = userOf(l1);
check("3.1 createEmployee: rol va ruxsatlar shablondan", r.result?.ok === true && u1?.role === "PRODUCTION" && JSON.stringify(u1.perms) === JSON.stringify(wp2.perms), [r.result, u1]);
// Login keyin beriladi (Xodimlar ro'yxatidagi «Login berish»): avval loginsiz karta
r = await kadr.action("employees/actions#createEmployee", [undefined, fd({ fullName: `LT Ikkinchi ${T}`, position: pos })], "/employees");
const e2 = q1(`select id from "Employee" where "fullName"=${lit(`LT Ikkinchi ${T}`)}`);
r = await kadr.action("employees/actions#grantLogin", [e2.id, undefined, fd({ role: "PRODUCTION", login: l2, password: PASS })], "/employees");
const u2 = userOf(l2);
check("3.2 grantLogin: rol va ruxsatlar shablondan", r.result?.ok === true && u2?.role === "PRODUCTION" && JSON.stringify(u2.perms) === JSON.stringify(wp2.perms), [r.result, u2]);
// Kadr boshqa bo'limni tanlasa — rol o'sha, shablon ruxsatlari nusxalanmaydi
r = await kadr.action("employees/actions#createEmployee", [undefined, fd({ fullName: `LT Uchinchi ${T}`, position: pos, role: "WAREHOUSE", login: l3, password: PASS })], "/employees");
const u3 = userOf(l3);
check("3.3 boshqa bo'lim tanlansa — shablon ruxsati qo'shilmaydi", r.result?.ok === true && u3?.role === "WAREHOUSE" && u3.perms == null, [r.result, u3]);

// ───────── 4. Mobil ilova ─────────
console.log("\n4. Mobil ilova (ECO / ERP ilova)");
let ml = await mobile("POST", "/api/mobile/auth/login", undefined, { login: l1, password: PASS });
let t1 = ml.json?.accessToken as string;
check("4.1 mobil login ishlaydi", ml.status === 200 && !!t1, ml);
const me = await mobile("GET", "/api/mobile/me", t1);
check("4.2 /me: rol PRODUCTION, ruxsat shablondan", me.json?.role === "PRODUCTION" && JSON.stringify(me.json?.perms?.orders) === JSON.stringify(["create"]), me.json);
let lp = await mobile("GET", "/api/mobile/list?key=production", t1);
const lo = await mobile("GET", "/api/mobile/list?key=orders", t1);
check("4.3 yopilgan modul (Ishlab chiqarish) ko'rinmaydi, Zayavkalar ochiq", lp.status >= 400 && lp.status < 500 && lo.status === 200, [lp.status, lo.status]);

// Shablon ruxsati o'zgaradi → lavozimdagi loginlarga qo'llanadi, qayta kirish shart emas
const sv1 = Number(u1.sv);
r = await saveTpl(dir, wp.id, { login: "on", loginRole: "PRODUCTION", "perm.production": "view" });
u1 = userOf(l1);
check("4.4 shablon o'zgarishi lavozimdagi barcha loginlarga qo'llandi", /3 ta foydalanuvchiga qo'llandi/.test(r.result?.note ?? "") && JSON.stringify(u1.perms) === JSON.stringify({ production: "view" }) && JSON.stringify(userOf(l2).perms) === JSON.stringify({ production: "view" }), [r.result, u1]);
check("4.5 faqat ruxsat o'zgardi — sessiya tugamadi", Number(u1.sv) === sv1, [sv1, u1.sv]);
lp = await mobile("GET", "/api/mobile/list?key=production", t1);
check("4.6 eski token bilan Ishlab chiqarish endi ochiladi", lp.status === 200, lp.status);
check("4.7 shu lavozimda boshqa bo'lim bilan ochilgan login ham shablon bo'limiga o'tdi", userOf(l3).role === "PRODUCTION" && Number(userOf(l3).sv) === Number(u3.sv) + 1, userOf(l3));
check("4.8 AuditLog: har login uchun yozuv", n(`select id from "AuditLog" where entity='User' and "entityId" in (${lit(u1.id)}, ${lit(u2.id)}, ${lit(u3.id)}) and after->>'via'=${lit(`lavozim:${pos}`)}`) === 3);

// Shablonda asosiy bo'lim almashadi → rol o'zgaradi, sessiya tugaydi
r = await saveTpl(dir, wp.id, { login: "on", loginRole: "WAREHOUSE", "perm.production": "view" });
u1 = userOf(l1);
check("4.9 asosiy bo'lim almashdi — rol WAREHOUSE, sessionVersion oshdi", u1.role === "WAREHOUSE" && Number(u1.sv) === sv1 + 1, u1);
const old = await mobile("GET", "/api/mobile/me", t1);
check("4.10 eski mobil token endi ishlamaydi (qayta kirish)", old.status === 401, old.status);
ml = await mobile("POST", "/api/mobile/auth/login", undefined, { login: l1, password: PASS });
t1 = ml.json?.accessToken;
const me2 = await mobile("GET", "/api/mobile/me", t1);
check("4.11 qayta kirgach — yangi bo'lim", me2.json?.role === "WAREHOUSE", me2.json);

// ───────── 5. Bir nechta xodimga birdan ─────────
console.log("\n5. Ruxsatlar → bir nechta xodimga birdan");
const dirId = userOf("test.direktor").id;
const ids = [u1.id, u2.id, dirId];
const before5 = n(`select id from "AuditLog" where entity='User' and "entityId" in (${lit(u1.id)}, ${lit(u2.id)})`);
r = await dir.action("settings/actions#bulkSaveUserPerms", [undefined, fd({ ids, "perm.customers": "view", "perm.orders": "custom", "act.orders": ["create", "confirm"] })], "/settings?tab=permissions");
const want = JSON.stringify({ orders: ["create", "confirm"], customers: "view" });
check("5.1 matritsa 2 xodimga qo'llandi, direktor o'tkazib yuborildi",
  /2 ta xodimga ruxsatlar qo'llandi/.test(r.result?.note ?? "") && /direktor hisobi o'tkazib yuborildi/.test(r.result?.note ?? ""), r.result ?? r.status);
check("5.2 ikkalasida ruxsat bir xil, direktorda perms yo'q", JSON.stringify(userOf(l1).perms) === want && JSON.stringify(userOf(l2).perms) === want && userOf("test.direktor").perms == null, [userOf(l1).perms, userOf(l2).perms]);
check("5.3 har xodimga alohida audit", n(`select id from "AuditLog" where entity='User' and "entityId" in (${lit(u1.id)}, ${lit(u2.id)})`) === before5 + 2);

// Shablon (rol bilan emas) — ruxsat shablondan, rol o'zgarmaydi, sessiya tugamaydi (4.9 dan keyin ikkalasi WAREHOUSE)
const s2 = Number(userOf(l2).sv), r2 = userOf(l2).role;
r = await dir.action("settings/actions#applyPermTemplate", [undefined, fd({ ids, template: wp.id })], "/settings?tab=permissions");
check("5.4 shablon (bo'limsiz): ruxsat shablondan, rol va sessiya o'zgarmadi",
  /2 ta xodimga/.test(r.result?.note ?? "") && JSON.stringify(userOf(l2).perms) === JSON.stringify({ production: "view" }) && userOf(l2).role === r2 && Number(userOf(l2).sv) === s2, [r.result, userOf(l2)]);
// Boshqa shablon bo'lim bilan — rol CASHIER, sessiya tugaydi
const kas = `Kassir LT ${T}`;
await inline(dir, kas, "CASHIER");
const kwp = q1(`select id from "WorkPosition" where name=${lit(kas)}`);
await saveTpl(dir, kwp.id, { login: "on", loginRole: "CASHIER", "perm.customers": "view" });
const s1 = Number(userOf(l1).sv);
r = await dir.action("settings/actions#applyPermTemplate", [undefined, fd({ ids, template: kwp.id, withRole: "on" })], "/settings?tab=permissions");
check("5.5 shablon bo'lim bilan: ikkalasi CASHIER, ruxsat shablondan, sessionVersion oshdi",
  /2 ta xodimga/.test(r.result?.note ?? "") && [l1, l2].every((l) => userOf(l).role === "CASHIER" && JSON.stringify(userOf(l).perms) === JSON.stringify({ customers: "view" }))
  && Number(userOf(l1).sv) === s1 + 1 && Number(userOf(l2).sv) === s2 + 1, [r.result, userOf(l1), userOf(l2)]);
r = await dir.action("settings/actions#applyPermTemplate", [undefined, fd({ ids, template: kwp.id, withRole: "on" })], "/settings?tab=permissions");
check("5.5b takror qo'llash — o'zgarish yo'q, sessiya tugamaydi", /0 ta xodimga/.test(r.result?.note ?? "") && /2 tasida o'zgarish yo'q/.test(r.result?.note ?? "") && Number(userOf(l1).sv) === s1 + 1, r.result);
// «Rol bo'yicha» — qo'shimcha ruxsatlar tozalanadi
r = await dir.action("settings/actions#applyPermTemplate", [undefined, fd({ ids: [u1.id, u2.id], template: "role" })], "/settings?tab=permissions");
check("5.6 «rol bo'yicha»: perms tozalandi", r.result?.ok === true && userOf(l1).perms == null && userOf(l2).perms == null, r.result);
// Kadr bulk qila olmaydi
const pBefore = JSON.stringify(userOf(l1).perms);
r = await kadr.action("settings/actions#bulkSaveUserPerms", [undefined, fd({ ids: [u1.id], "perm.customers": "write" })], "/settings?tab=permissions");
check("5.7 kadr bir nechta xodimga ruxsat bera olmaydi", JSON.stringify(userOf(l1).perms) === pBefore && !r.result?.ok, [r.status, r.result]);
r = await dir.action("settings/actions#applyPermTemplate", [undefined, fd({ template: "role" })], "/settings?tab=permissions");
check("5.8 xodim belgilanmasa — tushunarli xato", /Kamida bitta xodimni belgilang/.test(r.result?.error ?? ""), r.result);

// Shablon o'chirilsa — mavjud loginlar o'zgarmaydi
const roleBefore = userOf(l1).role;
r = await saveTpl(dir, wp.id, {});
check("5.9 shablon o'chirildi, loginlar joyida", r.result?.ok === true && q1(`select "loginRole" from "WorkPosition" where id=${lit(wp.id)}`).loginRole == null && userOf(l1).role === roleBefore, r.result);

// ───────── 6. Bo'lim → tugma → amal: oyna ruxsati (`@tugma`, `lib/perm-buttons.ts`) ─────────
console.log("\n6. Tugma (oyna) ruxsati");
const problems = catalogProblems();
check("6.1 katalog: har topshiriladigan amal aynan bitta tugmada", problems.length === 0, problems);
r = await dir.action("settings/actions#saveUserPerms", [u1.id, undefined, fd({ "perm.stock": "custom", "act.stock": ["@kirim", "receipt", "@yoq", "nope"], "perm.taminot": "none" })], "/settings?tab=permissions");
const p6 = userOf(l1).perms;
check("6.2 saqlandi: faqat katalogdagi oyna va amal", r.result?.ok === true && JSON.stringify(p6?.stock) === JSON.stringify(["@kirim", "receipt"]) && p6?.taminot === "none", [r.result, p6]);
const lt = new Client("lt1");
await lt.login(l1, PASS);
const denied = (x: { status: number; location: string | null }) => x.status >= 300 && x.status < 400 && /denied/.test(x.location ?? "");
const g = { kirim: await lt.get("/stock/prixod"), receipts: await lt.get("/receipts"), sklad: await lt.get("/stock"), chiqim: await lt.get("/stock/rasxod"), jonatma: await lt.get("/jonatma"), taminot: await lt.get("/taminot") };
check("6.3 berilgan oyna ochiladi (Kirim: /stock/prixod, /receipts)", g.kirim.status === 200 && g.receipts.status === 200, [g.kirim.status, g.kirim.location, g.receipts.status]);
check("6.4 berilmagan oynalar yopiq (Sklad, Chiqim, Jo'natmalar)", denied(g.sklad) && denied(g.chiqim) && denied(g.jonatma), [g.sklad.location, g.chiqim.location, g.jonatma.location]);
check("6.5 yopiq modul rol sahifasida ham yopiq (Ta'minot)", denied(g.taminot), [g.taminot.status, g.taminot.location]);
const menu = navFor("PRODUCTION", p6).map((i) => i.href);
// «Kirim» menyuda hech kimga band emas (Sklad sahifasidagi tugma orqali) — berilmagan oynalar ham chiqmaydi
check("6.6 menyuda berilmagan oyna yo'q (Sklad, Ta'minot), Kirim menyu bandi emas", !menu.includes("/receipts") && !menu.includes("/stock") && !menu.includes("/taminot"), menu);

// ───────── 7. Ruxsatli bo'lim (`Department`) va Xodimlar sahifasidagi «Yangi lavozim» ─────────
console.log("\n7. Ruxsatli bo'lim va yangi lavozim");
const BA = "otdel-kadr/bolim-actions";
const saveDept = (c: typeof dir, id: string | null, form: Record<string, unknown>) =>
  c.action(`${BA}#saveDepartment`, [id, undefined, fd(form)], id ? `/otdel-kadr/bolim/${id}` : "/otdel-kadr/bolim/new");
const newPos = (c: typeof dir, form: Record<string, unknown>) => c.action(`${BA}#createPositionWithAccess`, [undefined, fd(form)], "/employees");
const dName = `Laboratoriya ${T}`, dPos = `Laborant B ${T}`;
const dForm = { name: dName, role: "WAREHOUSE", newPositions: dPos, "perm.stock": "view", "perm.orders": "none", back: "employees" };
const same = (a: unknown, b: Record<string, unknown>) => JSON.stringify(Object.entries((a ?? {}) as object).sort()) === JSON.stringify(Object.entries(b).sort());
r = await saveDept(kadr, null, dForm);
check("7.1 kadr bo'lim yarata olmaydi", n(`select id from "Department" where name=${lit(dName)}`) === 0 && !/bolim|employees\?lavozim/.test(r.redirect ?? ""), [r.status, r.result, r.redirect]);
r = await saveDept(dir, null, { ...dForm, role: "DIRECTOR" });
check("7.2 DIRECTOR — bo'lim asosi bo'la olmaydi", /Asosiy bo'limni tanlang/.test(r.result?.error ?? ""), r.result);
r = await saveDept(dir, null, { ...dForm, name: "Sotuv" });
check("7.3 tizim bo'limi nomi bilan ochilmaydi", /tizim bo'limi/.test(r.result?.error ?? ""), r.result);
r = await saveDept(dir, null, dForm);
const dep = q1(`select id, role, perms from "Department" where name=${lit(dName)}`);
const posOf = (name: string) => q1(`select id, "loginRole", perms, "departmentId" from "WorkPosition" where name=${lit(name)}`);
check("7.4 bo'lim va lavozimi ochildi, lavozim rol va ruxsatni oldi, Xodimlarga qaytdi",
  dep?.role === "WAREHOUSE" && posOf(dPos)?.departmentId === dep.id && posOf(dPos).loginRole === "WAREHOUSE" && same(posOf(dPos).perms, { stock: "view", orders: "none" }) && /\/employees\?lavozim=/.test(r.redirect ?? ""), [r.redirect, dep, posOf(dPos)]);
r = await saveDept(dir, null, { ...dForm, name: dName.toUpperCase(), newPositions: "" });
check("7.5 bir xil nomli bo'lim — xato", /allaqachon bor/.test(r.result?.error ?? ""), r.result);
const l7 = `lt7${T}`.toLowerCase();
r = await kadr.action("employees/actions#createEmployee", [undefined, fd({ fullName: `LT Yettinchi ${T}`, position: dPos, role: "WAREHOUSE", login: l7, password: PASS })], "/employees");
let u7 = userOf(l7);
check("7.6 lavozimga ochilgan login bo'lim roli va ruxsati bilan", r.result?.ok === true && u7?.role === "WAREHOUSE" && same(u7.perms, { stock: "view", orders: "none" }), [r.result, u7]);
const c7 = new Client("lt7");
await c7.login(l7, PASS);
const g7 = { stock: await c7.get("/stock"), orders: await c7.get("/orders") };
check("7.7 login bilan kirildi: Sklad ochiq, Zayavkalar yopiq", g7.stock.status === 200 && denied(g7.orders), [g7.stock.status, g7.stock.location, g7.orders.location]);
// Shaxsiy sozlangan ruxsat faqat nom/izoh o'zgarganda ustidan yozilmaydi
await dir.action("settings/actions#saveUserPerms", [u7.id, undefined, fd({ "perm.stock": "write" })], "/settings?tab=permissions");
r = await saveDept(dir, dep.id, { ...dForm, newPositions: "", note: "yangi izoh", positionId: [posOf(dPos).id] });
check("7.8 faqat izoh o'zgardi — loginlarga tegilmadi", r.result?.ok === true && same(userOf(l7).perms, { stock: "write" }), [r.result, userOf(l7)]);
r = await saveDept(dir, dep.id, { ...dForm, newPositions: "", positionId: [posOf(dPos).id], "perm.stock": "none" });
u7 = userOf(l7);
check("7.9 bo'lim ruxsati o'zgardi — lavozim va login egasiga qo'llandi", /1 ta foydalanuvchiga/.test(r.result?.note ?? "") && same(u7.perms, { stock: "none", orders: "none" }) && same(posOf(dPos).perms, { stock: "none", orders: "none" }), [r.result, u7]);
check("7.10 ochiq sessiyada ham yopildi (Sklad)", denied(await c7.get("/stock")));
r = await dir.action(`${BA}#deleteDepartment`, [dep.id], "/otdel-kadr?tab=lavozimlar");
check("7.11 lavozimi bor bo'lim o'chirilmaydi", /avval ularni bo'limdan chiqaring/.test(r.result?.error ?? ""), r.result);
const p7a = `Oddiy B ${T}`, p7b = `Tarozibon B ${T}`, p7c = `Nazoratchi B ${T}`;
r = await newPos(kadr, { name: p7b, access: `dept:${dep.id}` });
check("7.12 kadr tizimga kiradigan lavozim ocholmaydi", /faqat direktor/.test(r.result?.error ?? "") && !posOf(p7b), r.result);
r = await newPos(kadr, { name: p7a });
check("7.13 kadr oddiy lavozim ochadi", r.result?.ok === true && posOf(p7a)?.loginRole == null, r.result);
r = await newPos(dir, { name: p7b, access: `dept:${dep.id}` });
check("7.14 direktor: lavozim bo'limga biriktirilib ochildi", r.result?.ok === true && posOf(p7b)?.departmentId === dep.id && same(posOf(p7b).perms, { stock: "none", orders: "none" }), [r.result, posOf(p7b)]);
r = await newPos(dir, { name: p7c, access: "role:SALES", "perm.orders": "view" });
check("7.15 direktor: lavozim o'z ruxsati bilan ochildi", r.result?.ok === true && posOf(p7c)?.loginRole === "SALES" && same(posOf(p7c).perms, { orders: "view" }), [r.result, posOf(p7c)]);
r = await saveTpl(dir, posOf(p7c).id, { login: "on", departmentId: dep.id });
check("7.16 login shabloni orqali bo'limga biriktirildi", r.result?.ok === true && posOf(p7c).departmentId === dep.id && posOf(p7c).loginRole === "WAREHOUSE", [r.result, posOf(p7c)]);
r = await saveDept(dir, dep.id, { ...dForm, newPositions: "", "perm.stock": "none" });
check("7.17 lavozimlar bo'limdan chiqdi, ruxsati o'zida qoldi", posOf(dPos).departmentId == null && posOf(dPos).loginRole === "WAREHOUSE" && same(userOf(l7).perms, { stock: "none", orders: "none" }), [r.result, posOf(dPos)]);
r = await dir.action(`${BA}#deleteDepartment`, [dep.id], "/otdel-kadr?tab=lavozimlar");
check("7.18 bo'sh bo'lim o'chirildi, audit yozildi", r.result?.ok === true && n(`select id from "AuditLog" where entity='Department' and "entityId"=${lit(dep.id)} and action in ('CREATE','DELETE')`) === 2, r.result);
check("7.19 kadrga bo'lim sahifasi yopiq", (await kadr.get("/otdel-kadr/bolim/new")).status >= 300);

// ───────── 8. «Qo'lda qator» tugmalari — alohida ruxsat ─────────
console.log("\n8. Qo'lda qator ruxsati");
const RA = "sales/realizatsiya/actions", LA = "logistika/actions";
const REAL = "/sales/realizatsiya", HV = "/logistika/tabel?view=hisob";
// Oddiy ishchi rolida (Logistika) — rol bo'yicha ikkalasi ham bor
await dir.action("settings/actions#applyPermTemplate", [undefined, fd({ ids: [u7.id], template: "role" })], "/settings?tab=permissions");
exec(`update "User" set role='LOGISTICS' where id=${lit(u7.id)}`);
await c7.login(l7, PASS);
const perms8 = async (acts: string[]) => {
  await dir.action("settings/actions#saveUserPerms", [u7.id, undefined, fd({ "perm.logistika": "custom", "act.logistika": acts })], "/settings?tab=permissions");
  return userOf(l7).perms?.logistika as string[];
};
const hasReal = async () => /Qo'lda qator<|Qo&#x27;lda qator</.test((await c7.get(REAL)).text);
const tryReal = () => c7.action(`${RA}#createRealizationAction`, [undefined, fd({})], REAL);
const tryLedger = () => c7.action(`${LA}#createLedgerRowAction`, [undefined, fd({})], HV);
const refused = (x: { text: string; result?: { error?: string } }) => !x.result?.error || /ruxsat/i.test(x.result.error);
check("8.1 rol bo'yicha: tugma bor, server qabul qiladi (forma xatosi)", await hasReal() && !refused(await tryReal()) && !refused(await tryLedger()));
check("8.2 ruxsat saqlandi (oynasiz tugma belgisi bilan)", JSON.stringify(await perms8(["@realizatsiya", "real_manual"])) === JSON.stringify(["@realizatsiya", "real_manual"]), userOf(l7).perms);
check("8.3 faqat tahrir ruxsati: «Qo'lda qator» yo'q, server rad etadi", !(await hasReal()) && refused(await tryReal()));
await perms8(["@realizatsiya", "real_add"]);
check("8.4 «Qo'lda qator» ruxsati: tugma chiqdi, server qabul qiladi", await hasReal() && !refused(await tryReal()));
check("8.5 u boshqa Logistika oynalarini ochmaydi, Hisob varag'iga qator qo'sholmaydi", denied(await c7.get("/logistika/tabel")) && refused(await tryLedger()));
await perms8(["@tabel", "ledger"]);
check("8.6 Hisob varag'i: tahrir ruxsati qator qo'shishni bermaydi", refused(await tryLedger()));
await perms8(["@tabel", "ledger_add"]);
check("8.7 Hisob varag'i: «Qator qo'shish» ruxsati ishlaydi", !refused(await tryLedger()));

summary("login-templates:");
