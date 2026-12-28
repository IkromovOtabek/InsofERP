import type { Session } from "@/lib/auth";
import { canArchive, canDownload, canPtz, visibleCameras } from "@/lib/kamera/access";
import { hub } from "@/lib/kamera/hub";
import type { Cam, CamCaps, CamInfo } from "./types";

/** Xodim ko'ra oladigan kameralar — sahifalar brauzerga beradigan ko'rinishda. */
export const loadCams = async (s: Session): Promise<Cam[]> => (await visibleCameras(s)).map((c) => {
  const { ptz = null, audio = null, archive = null } = (c.info ?? {}) as CamInfo;
  return { id: c.id, name: c.name || c.sourceName, online: hub.online(c.agentId, c.ref), siteId: c.siteId, site: c.site?.name ?? null, location: c.location, info: { ptz, audio, archive } };
});

export const camCaps = (s: Session): CamCaps => ({ archive: canArchive(s), ptz: canPtz(s), download: canDownload(s) });
