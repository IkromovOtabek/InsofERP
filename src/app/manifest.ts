import type { MetadataRoute } from "next";

/**
 * Kompyuterga o'rnatiladigan ilova (Chrome/Edge → «Insof ERP'ni o'rnatish»): alohida oynada, vazifalar panelida o'z belgisi bilan.
 * Sotuv CRM va brauzer telefoni shu oynada ishlaydi; kiruvchi qo'ng'iroq kompyuter bildirishnomasi bilan keladi (`public/pbx-sw.js`).
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Insof ERP",
    short_name: "Insof ERP",
    description: "Insof ERP — sotuv CRM, call-markaz va korxona boshqaruvi",
    id: "/dashboard",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    background_color: "#ffffff",
    theme_color: "#4f6ebe",
    icons: [
      { src: "/pwa/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/pwa/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/pwa/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "Sotuv CRM", url: "/crm" },
      { name: "Call-markaz", url: "/crm/callcenter" },
    ],
  };
}
