/** Kamera imkoniyatlari — zavod dasturi aniqlaydi; null — hali noma'lum */
export type CamInfo = { ptz?: boolean | null; audio?: boolean | null; archive?: boolean | null };
export type Cam = {
  id: string; name: string; online: boolean | null;
  siteId: string | null; site: string | null; location: string | null; info: CamInfo;
};
/** Xodim kamera oynasida nimalar qila oladi */
export type CamCaps = { archive: boolean; ptz: boolean; download: boolean };
export type CamStatus = { id: string; online: boolean | null; shot: number | null; agent: boolean; recording?: boolean | null };
