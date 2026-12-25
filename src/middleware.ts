import { NextResponse, type NextRequest } from "next/server";
import { jwtVerify } from "jose";
import { OWN_PAGE_ONLY, PATH_HEADER, alwaysOpen, moduleForPath, ownPageAllows, pathAllowed } from "@/lib/nav";
import type { Role } from "@/generated/prisma";
import { authSecret, JWT_ALGS } from "@/lib/secret";
import { redirectUrl } from "@/lib/redirect-url";
import { arendaRedirect } from "@/lib/arenda-host";

/**
 * Login talab qilmaydigan yo'llar: ommaviy taqdimot, saytning mahsulot va maqola sahifalari (uz va /ru/), maxfiylik siyosati (do'konlar uchun), ilova o'rnatish qo'llanmasi, login, QR tekshiruv, Telegram, Insof ECO va amoCRM webhook'lari
 * (maxfiy token/imzo bilan himoyalangan), CRM botlari API'si (`/api/crm/*`, CRM_BOT_TOKEN), `/api/health` (deploy va kuzatuv uchun, maxfiy ma'lumotsiz), zavoddagi kamera dasturi (`/api/kamera/agent/*`, o'z kaliti — `lib/kamera/agent-auth.ts`) tashqi xizmatlar API'si (`/api/v1/*`, o'z kaliti — `lib/api/gate.ts`) va mobil ilova API'si (o'z Bearer tokeni bilan himoyalangan —
 * `lib/mobile/auth.ts`; cookie sessiyasiga tayanmaydi).
 */
const isPublic = (p: string) =>
  p.startsWith("/taqdimot") || p.startsWith("/maxfiylik") || p.startsWith("/mahsulot/") || p === "/maqolalar" || p.startsWith("/maqolalar/") || p.startsWith("/ru/produkciya/") || p === "/ru/stati" || p.startsWith("/ru/stati/") || p === "/yuklab-olish" || p.startsWith("/login") || p.startsWith("/verify") || p.startsWith("/taklif/") || p.startsWith("/z/") || p.startsWith("/yx/") || p.startsWith("/k/") || p.startsWith("/fms/") || p.startsWith("/api/public") || p.startsWith("/api/telegram") || p.startsWith("/api/eco") || p.startsWith("/api/amocrm/webhook/") || p.startsWith("/api/crm/") || p.startsWith("/api/mobile") || p === "/api/v1" || p.startsWith("/api/v1/") || p.startsWith("/api/kamera/agent/") || p.startsWith("/api/control") || p === "/api/health" || p === "/api/logout";

/**
 * Markaziy panel (INSOF_MODE=control, admin.insof.uz): korxona sahifalari yo'q — faqat /superadmin.
 * Sessiya — alohida `insof_admin` cookie (`typ: "admin"`); to'liq tekshiruv `requireAdmin` da (control baza).
 */
async function controlMiddleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  // Holat tekshiruvi (deploy.sh, health-watch.sh) — login'siz, maxfiy ma'lumotsiz
  if (pathname === "/api/health") return NextResponse.next();
  if (!pathname.startsWith("/superadmin")) return NextResponse.redirect(redirectUrl(req, "/superadmin"));
  if (pathname.startsWith("/superadmin/login")) return NextResponse.next();
  const token = req.cookies.get("insof_admin")?.value;
  let ok = false;
  if (token) {
    try {
      const { payload } = await jwtVerify(token, authSecret(), { algorithms: JWT_ALGS });
      ok = payload.typ === "admin";
    } catch { ok = false; }
  }
  return ok ? NextResponse.next() : NextResponse.redirect(redirectUrl(req, "/superadmin/login"));
}

export async function middleware(req: NextRequest) {
  if (process.env.INSOF_MODE === "control") return controlMiddleware(req);
  // Korxona jarayonida markaziy panel yo'q
  if (req.nextUrl.pathname.startsWith("/superadmin")) return new NextResponse("Not found", { status: 404 });
  const token = req.cookies.get("insof_session")?.value;
  let role: Role | null = null;
  if (token) {
    // Bu yerda faqat imzo va muddat (Edge'da baza yo'q); hisob faolligi va sessionVersion
    // sahifa/action ichida `getSession` da bazadan tekshiriladi.
    // Mobil ilova tokenlari (`typ`: access/refresh, 30 kungacha) veb cookie sifatida o'tmaydi
    try {
      const { payload } = await jwtVerify(token, authSecret(), { algorithms: JWT_ALGS });
      role = payload.typ === undefined && typeof payload.userId === "string" ? (payload.role as Role) : null;
    } catch { role = null; }
  }
  const { pathname } = req.nextUrl;
  // Arenda domeni (lib/arenda-host.ts): u yerda faqat Arenda bo'limi; asosiy domendagi /arenda — o'sha domenga
  const arenda = arendaRedirect(req, role);
  if (arenda) return arenda;

  // "/" — ommaviy sayt (landing). Xodim tizimga kirgan bo'lsa ham shu yerda qoladi:
  // kabinetga o'tish uchun sahifada alohida havola bor.
  if (pathname === "/") return NextResponse.next();
  // `?yangi=1` — belgisiz yangi tab (components/tab-gate.tsx): kirgan bo'lsa ham login formasi ochiladi
  if (role && pathname.startsWith("/login") && !req.nextUrl.searchParams.has("yangi")) return NextResponse.redirect(redirectUrl(req, "/dashboard"));
  if (isPublic(pathname)) return NextResponse.next();
  if (!role) return NextResponse.redirect(redirectUrl(req, "/login"));
  // Haydovchi va brigadir vebda faqat o'z sahifasini ko'radi (asosiy ish joyi — ilova)
  const ownPage = OWN_PAGE_ONLY[role];
  if (ownPage && !ownPageAllows(role, pathname) && !alwaysOpen(pathname) && !pathname.startsWith("/api/")) {
    return NextResponse.redirect(redirectUrl(req, ownPage));
  }
  // API marshrutlari ruxsatni o'zi tekshiradi (getSession + rol/canDo) — sahifa qoidasi (NAV) ularga qo'llanmaydi,
  // aks holda direktor bo'lmagan rollar uchun /api/geo, /api/ai, /api/scan bloklanib qoladi.
  if (pathname.startsWith("/api/")) return NextResponse.next();
  // Direktor bergan modul ruxsati (User.perms) tokenda yo'q — u bazada, o'zgarsa qayta kirmasdan kuchga kiradi.
  // Shuning uchun rol ko'rmaydigan MODUL yo'lini sahifaning o'ziga o'tkazamiz: modul sahifalarining har biri
  // `requirePage`/`requireRoles` bilan perms'ni bazadan tekshiradi (aks holda Ish boshqaruvchiga berilgan
  // "Sotuv: ko'rish" shu yerda rad etilardi). Modulga kirmagan yo'llar — avvalgidek faqat rol bo'yicha.
  if (!pathAllowed(pathname, role) && !moduleForPath(pathname)) return NextResponse.redirect(redirectUrl(req, "/dashboard?denied=1"));
  // Sahifa himoyasi (`requirePage`) oyna ruxsatini aniq yo'l bo'yicha tekshirsin: sahifa statik prefiks beradi
  // (/stock/prixod → "/stock"), oyna esa ichkaridagi yo'lga bog'liq. Mijoz yuborgan qiymat har doim ustidan yoziladi
  const headers = new Headers(req.headers);
  headers.set(PATH_HEADER, pathname);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  // `media` va `taqdimot` — ommaviy saytdagi surat va videolar (`public/…`). Ular tekshiruvdan
  // o'tsa, tizimga kirmagan mehmon uchun /login ga yo'naltiriladi va banner ochilmaydi.
  // `robots.txt`/`sitemap.xml` — Google shu yo'llarni mehmon sifatida o'qiydi.
  // `uploads` bu ro'yxatda yo'q: u hujjatlar uchun, himoyada qoladi.
  matcher: ["/((?!_next/static|_next/image|media/|taqdimot/|pwa/|favicon.ico|icon.svg|robots.txt|sitemap.xml|manifest.webmanifest|pbx-sw.js).*)"],
};
