import { api } from './api';
import { AddonEntry, MediaDetail, MediaSummary, MediaType, StreamCandidate, SubtitleTrack } from './types';
import { classifyStreamFormat, classifyStreamLanguage, parsePartInfo } from './smartStreams';

interface StremioManifest {
  id: string;
  name: string;
  resources?: Array<string | { name: string; types?: string[]; idPrefixes?: string[] }>;
  types?: string[];
  catalogs?: Array<{ type: string; id: string; name?: string; extra?: Array<{ name: string; isRequired?: boolean }> }>;
}

const manifestCache = new Map<string, StremioManifest | null>();

function normalizeBase(url: string): string {
  const clean = url.trim().replace(/\/manifest\.json\/?$/i, '').replace(/\/+$/, '');
  return clean;
}

async function fetchJsonViaRelay<T = unknown>(url: string, timeout = 12): Promise<T | null> {
  try {
    // Same-origin URLs (e.g. /empfehlungen/...) go direct without relay
    const isSameOrigin =
      typeof window !== 'undefined' &&
      (url.startsWith('/') || url.startsWith(window.location.origin));
    if (isSameOrigin) {
      const res = await fetch(url, { credentials: 'same-origin' });
      if (!res.ok) return null;
      return (await res.json()) as T;
    }
    const res = await api.proxyFetch({ url, method: 'GET', timeout });
    if (!res.ok || !res.text) return null;
    return JSON.parse(res.text) as T;
  } catch {
    return null;
  }
}

export async function fetchAddonManifest(addonUrl: string): Promise<StremioManifest | null> {
  const base = normalizeBase(addonUrl);
  if (manifestCache.has(base)) return manifestCache.get(base) || null;
  const manifest = await fetchJsonViaRelay<StremioManifest>(`${base}/manifest.json`, 10);
  manifestCache.set(base, manifest);
  return manifest;
}

function mapStremioMeta(raw: Record<string, unknown>, fallbackType: MediaType, sourceLabel?: string): MediaSummary {
  const rawType = String(raw.type || fallbackType);
  const type: MediaType = rawType === 'movie' ? 'movie' : 'series';
  const id = String(raw.id || '');
  const imdbId = id.startsWith('tt') ? id : typeof raw.imdb_id === 'string' ? raw.imdb_id : undefined;
  const tmdbId = id.startsWith('tmdb:') ? Number(id.slice(5)) : undefined;
  return {
    id,
    imdbId,
    tmdbId: Number.isFinite(tmdbId) ? tmdbId : undefined,
    type,
    title: String(raw.name || raw.title || ''),
    overview: String(raw.description || ''),
    poster: typeof raw.poster === 'string' ? raw.poster : undefined,
    backdrop: typeof raw.background === 'string' ? raw.background : undefined,
    logo: typeof raw.logo === 'string' ? raw.logo : undefined,
    year: raw.releaseInfo ? String(raw.releaseInfo).slice(0, 4) : undefined,
    rating: raw.imdbRating ? Number(raw.imdbRating) || undefined : undefined,
    genres: Array.isArray(raw.genres) ? raw.genres.map(String) : undefined,
    sourceLabel,
  };
}

export async function fetchAddonCatalogRows(
  addons: AddonEntry[],
  maxRows = 6,
): Promise<Array<{ id: string; title: string; items: MediaSummary[] }>> {
  const enabled = addons.filter((a) => a.enabled);
  const rows: Array<{ id: string; title: string; items: MediaSummary[] }> = [];

  // Prioritize personal recommendations addon (/empfehlungen/) first
  const ordered = [...enabled].sort((a, b) => {
    const aRec = a.url.includes('/empfehlungen/') ? 0 : 1;
    const bRec = b.url.includes('/empfehlungen/') ? 0 : 1;
    return aRec - bRec || a.sort_order - b.sort_order;
  });

  for (const addon of ordered) {
    if (rows.length >= maxRows) break;
    const manifest = await fetchAddonManifest(addon.url);
    if (!manifest?.catalogs?.length) continue;
    const base = normalizeBase(addon.url);
    for (const cat of manifest.catalogs) {
      if (rows.length >= maxRows) break;
      if (cat.extra?.some((e) => e.isRequired)) continue;
      if (cat.type !== 'movie' && cat.type !== 'series') continue;
      const data = await fetchJsonViaRelay<{ metas?: Record<string, unknown>[] }>(
        `${base}/catalog/${encodeURIComponent(cat.type)}/${encodeURIComponent(cat.id)}.json`,
        10,
      );
      const items = (data?.metas || [])
        .slice(0, 24)
        .map((m) => mapStremioMeta(m, cat.type === 'movie' ? 'movie' : 'series', manifest.name));
      if (items.length) {
        rows.push({
          id: `addon:${manifest.id}:${cat.type}:${cat.id}`,
          title: cat.name ? `${cat.name}` : manifest.name,
          items,
        });
      }
    }
  }
  return rows;
}

export async function fetchAddonMetaFallback(
  addons: AddonEntry[],
  contentId: string,
  type: MediaType,
): Promise<MediaDetail | null> {
  for (const addon of addons.filter((a) => a.enabled)) {
    const manifest = await fetchAddonManifest(addon.url);
    if (!manifest) continue;
    const supportsMeta = (manifest.resources || []).some((r) =>
      typeof r === 'string' ? r === 'meta' : r.name === 'meta',
    );
    if (!supportsMeta) continue;
    const base = normalizeBase(addon.url);
    const data = await fetchJsonViaRelay<{ meta?: Record<string, unknown> }>(
      `${base}/meta/${encodeURIComponent(type)}/${encodeURIComponent(contentId)}.json`,
      10,
    );
    const m = data?.meta;
    if (!m) continue;
    const baseSummary = mapStremioMeta(m, type, manifest.name);
    const videos = Array.isArray(m.videos) ? (m.videos as Array<Record<string, unknown>>) : [];
    const bySeason = new Map<number, NonNullable<MediaDetail['seasons']>[number]>();
    for (const v of videos) {
      const s = Number(v.season ?? 1);
      const e = Number(v.episode ?? v.number ?? 1);
      if (!bySeason.has(s)) {
        bySeason.set(s, { seasonNumber: s, name: `Staffel ${s}`, episodeCount: 0, episodes: [] });
      }
      const bucket = bySeason.get(s)!;
      bucket.episodes!.push({
        season: s,
        episode: e,
        title: String(v.title || v.name || `Folge ${e}`),
        overview: String(v.overview || v.description || ''),
        still: typeof v.thumbnail === 'string' ? v.thumbnail : undefined,
        airDate: v.released ? String(v.released).slice(0, 10) : undefined,
      });
      bucket.episodeCount = bucket.episodes!.length;
    }
    const seasons = [...bySeason.values()].sort((a, b) => a.seasonNumber - b.seasonNumber);
    seasons.forEach((s) => s.episodes?.sort((a, b) => a.episode - b.episode));
    return { ...baseSummary, seasons };
  }
  return null;
}

export async function fetchAddonStreams(
  addons: AddonEntry[],
  type: MediaType,
  videoId: string,
): Promise<StreamCandidate[]> {
  const candidates: StreamCandidate[] = [];
  const enabled = addons.filter((a) => a.enabled);

  await Promise.all(
    enabled.map(async (addon) => {
      const manifest = await fetchAddonManifest(addon.url);
      if (!manifest) return;
      const supportsStream = (manifest.resources || []).some((r) =>
        typeof r === 'string' ? r === 'stream' : r.name === 'stream',
      );
      if (!supportsStream) return;
      const base = normalizeBase(addon.url);
      const data = await fetchJsonViaRelay<{ streams?: Array<Record<string, unknown>> }>(
        `${base}/stream/${encodeURIComponent(type)}/${encodeURIComponent(videoId)}.json`,
        14,
      );
      for (const [idx, s] of (data?.streams || []).entries()) {
        const url = typeof s.url === 'string' ? s.url.trim() : '';
        if (!url || !/^https?:\/\//i.test(url)) continue;
        const name = String(s.name || manifest.name || 'Add-on');
        const title = String(s.title || s.description || '');
        const hints = (s.behaviorHints || {}) as Record<string, unknown>;
        const proxyHeaders = (hints.proxyHeaders as { request?: Record<string, string> })?.request;
        const headers = (s.headers as Record<string, string>) || proxyHeaders;
        const part = parsePartInfo(`${name} ${title}`);
        const format = classifyStreamFormat(url, `${name} ${title}`, String(s.streamType || ''));
        const language = classifyStreamLanguage(`${name} ${title}`);
        const subs = Array.isArray(s.subtitles)
          ? (s.subtitles as Array<Record<string, unknown>>)
              .filter((sub) => typeof sub.url === 'string')
              .map((sub) => ({ url: String(sub.url), lang: String(sub.lang || 'und'), label: String(sub.label || sub.lang || '') }))
          : undefined;
        candidates.push({
          id: `addon:${manifest.id}:${idx}:${url.slice(-24)}`,
          name,
          title,
          description: title,
          url,
          headers,
          provider: manifest.name || addon.name || 'Add-on',
          providerId: manifest.id || base,
          quality: /\b2160p|4k\b/i.test(`${name} ${title}`)
            ? '4K'
            : /\b1080p\b/i.test(`${name} ${title}`)
              ? '1080p'
              : /\b720p\b/i.test(`${name} ${title}`)
                ? '720p'
                : format === 'HLS'
                  ? 'HLS'
                  : 'MP4',
          format,
          language,
          isDirect: true,
          partNumber: part?.part,
          partTotal: part?.total,
          bingeGroup: typeof hints.bingeGroup === 'string' ? hints.bingeGroup : undefined,
          filename: typeof hints.filename === 'string' ? hints.filename : undefined,
          subtitles: subs,
        });
      }
    }),
  );

  return candidates;
}

export async function fetchOpenSubtitles(
  addons: AddonEntry[],
  type: MediaType,
  videoId: string,
): Promise<SubtitleTrack[]> {
  const subAddons = addons.filter((a) => a.enabled && /opensubtitles|subtitles/i.test(a.url));
  const urls = subAddons.length ? subAddons.map((a) => a.url) : ['https://opensubtitles-v3.strem.io'];
  const tracks: SubtitleTrack[] = [];
  const seen = new Set<string>();

  await Promise.all(
    urls.map(async (addonUrl) => {
      const base = normalizeBase(addonUrl);
      const data = await fetchJsonViaRelay<{ subtitles?: Array<Record<string, unknown>> }>(
        `${base}/subtitles/${encodeURIComponent(type)}/${encodeURIComponent(videoId)}.json`,
        10,
      );
      for (const [idx, sub] of (data?.subtitles || []).entries()) {
        const url = typeof sub.url === 'string' ? sub.url : '';
        if (!url || seen.has(url)) continue;
        seen.add(url);
        const lang = String(sub.lang || 'und').toLowerCase();
        tracks.push({
          id: `os:${idx}:${lang}:${url.slice(-16)}`,
          lang,
          label: formatLangLabel(lang, idx + 1),
          url,
          source: 'OpenSubtitles',
        });
      }
    }),
  );

  // Prefer German and English at top
  const rank = (l: string) => (l.startsWith('de') || l === 'ger' || l === 'deu' ? 0 : l.startsWith('en') || l === 'eng' ? 1 : 2);
  return tracks.sort((a, b) => rank(a.lang) - rank(b.lang)).slice(0, 40);
}

export function formatLangLabel(code: string, num?: number): string {
  const c = code.toLowerCase();
  const map: Record<string, string> = {
    de: 'Deutsch',
    deu: 'Deutsch',
    ger: 'Deutsch',
    en: 'Englisch',
    eng: 'Englisch',
    fr: 'Französisch',
    fre: 'Französisch',
    es: 'Spanisch',
    spa: 'Spanisch',
    it: 'Italienisch',
    ita: 'Italienisch',
    ja: 'Japanisch',
    jpn: 'Japanisch',
    tr: 'Türkisch',
    tur: 'Türkisch',
  };
  const name = map[c] || c.toUpperCase();
  return num ? `${name} #${num}` : name;
}
