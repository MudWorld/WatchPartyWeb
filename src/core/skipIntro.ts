import { api } from './api';
import { MediaType, SkipInterval } from './types';

const INTRODB_BASE = 'https://api.introdb.app';
const ANISKIP_BASE = 'https://api.aniskip.com/v2';
const ANIMESKIP_BASE = 'https://api.anime-skip.com/graphql';
const ARM_BASE = 'https://arm.haglund.dev/api/v2';

/** Exact 6 German labels matching Android TV Build 23 & PC 0.2.34 */
export function skipLabelFor(type: SkipInterval['type']): string {
  switch (type) {
    case 'intro':
      return 'Intro überspringen';
    case 'recap':
      return 'Rückblick überspringen';
    case 'outro':
      return 'Ende überspringen';
    case 'credits':
      return 'Abspann überspringen';
    case 'post_credits':
      return 'Zur Abspannszene';
  }
}

async function relayJson<T = unknown>(
  url: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<T | null> {
  try {
    const res = await api.proxyFetch({
      url,
      method: opts.method || 'GET',
      headers: opts.headers,
      body: opts.body,
      timeout: 8,
    });
    if (!res.ok || !res.text) return null;
    return JSON.parse(res.text) as T;
  } catch {
    return null;
  }
}

function mapSegmentType(raw: string): SkipInterval['type'] | null {
  const s = raw.trim().toLowerCase();
  if (s === 'intro' || s === 'op' || s === 'opening' || s === 'mixed-op') return 'intro';
  if (s === 'recap') return 'recap';
  if (s === 'outro' || s === 'ed' || s === 'ending' || s === 'mixed-ed') return 'outro';
  if (s === 'credits') return 'credits';
  if (s === 'post_credits' || s === 'post-credits' || s === 'postcredits' || s === 'preview') return 'post_credits';
  return null;
}

export async function resolveAnimeIds(imdbId?: string, tmdbId?: number): Promise<{ malId?: number; anilistId?: number }> {
  const urls: string[] = [];
  if (imdbId?.startsWith('tt')) urls.push(`${ARM_BASE}/imdb?id=${encodeURIComponent(imdbId)}`);
  if (tmdbId) urls.push(`${ARM_BASE}/themoviedb?id=${encodeURIComponent(String(tmdbId))}`);

  for (const url of urls) {
    const data = await relayJson<Array<{ myanimelist?: number; anilist?: number }>>(url);
    if (Array.isArray(data) && data.length) {
      const hit = data.find((x) => x.myanimelist || x.anilist) || data[0];
      if (hit?.myanimelist || hit?.anilist) {
        return { malId: hit.myanimelist, anilistId: hit.anilist };
      }
    }
  }
  return {};
}

export async function fetchSkipIntervals(args: {
  imdbId?: string;
  tmdbId?: number;
  type: MediaType;
  season?: number;
  episode?: number;
  isAnime?: boolean;
  animeSkipClientId?: string;
}): Promise<SkipInterval[]> {
  const intervals: SkipInterval[] = [];

  // 1. IntroDB (series & movies)
  if (args.imdbId?.startsWith('tt')) {
    const qs = new URLSearchParams({ imdb_id: args.imdbId });
    if (args.type === 'series' && args.season != null && args.episode != null) {
      qs.set('season', String(args.season));
      qs.set('episode', String(args.episode));
    }
    const introDb = await relayJson<Record<string, unknown>>(`${INTRODB_BASE}/segments?${qs.toString()}`);
    if (introDb && typeof introDb === 'object') {
      const candidates: Array<[string, unknown]> = [
        ['intro', introDb.intro],
        ['recap', introDb.recap],
        ['outro', introDb.outro],
        ['credits', introDb.credits],
        ['post_credits', introDb.post_credits],
      ];
      for (const [k, seg] of candidates) {
        if (seg && typeof seg === 'object') {
          const obj = seg as Record<string, unknown>;
          const start = Number(obj.start_sec ?? (Number(obj.start_ms) / 1000));
          const end = Number(obj.end_sec ?? (Number(obj.end_ms) / 1000));
          const mapped = mapSegmentType(k);
          if (mapped && Number.isFinite(start) && Number.isFinite(end) && end > start + 2) {
            intervals.push({ type: mapped, startSec: start, endSec: end, source: 'introdb' });
          }
        }
      }
      // Also support array-shaped responses
      if (Array.isArray(introDb.segments)) {
        for (const seg of introDb.segments as Array<Record<string, unknown>>) {
          const mapped = mapSegmentType(String(seg.type || seg.segment_type || ''));
          const start = Number(seg.start_sec ?? (Number(seg.start_ms) / 1000));
          const end = Number(seg.end_sec ?? (Number(seg.end_ms) / 1000));
          if (mapped && Number.isFinite(start) && Number.isFinite(end) && end > start + 2) {
            intervals.push({ type: mapped, startSec: start, endSec: end, source: 'introdb' });
          }
        }
      }
    }
  }

  // 2. Anime: ARM -> AniSkip + Anime-Skip
  if (args.type === 'series' && args.episode != null && (args.isAnime || intervals.length === 0)) {
    const ids = await resolveAnimeIds(args.imdbId, args.tmdbId);
    if (ids.malId) {
      const aniSkipUrl =
        `${ANISKIP_BASE}/skip-times/${ids.malId}/${args.episode}` +
        `?types=op&types=ed&types=recap&types=mixed-op&types=mixed-ed&episodeLength=0`;
      const data = await relayJson<{
        found?: boolean;
        results?: Array<{ skipType: string; interval?: { startTime: number; endTime: number } }>;
      }>(aniSkipUrl);
      if (data?.found && Array.isArray(data.results)) {
        for (const r of data.results) {
          const mapped = mapSegmentType(r.skipType || '');
          const start = Number(r.interval?.startTime);
          const end = Number(r.interval?.endTime);
          if (mapped && Number.isFinite(start) && Number.isFinite(end) && end > start + 2) {
            if (!intervals.some((x) => x.type === mapped)) {
              intervals.push({ type: mapped, startSec: start, endSec: end, source: 'aniskip' });
            }
          }
        }
      }
    }

    if (ids.anilistId && args.animeSkipClientId && intervals.length === 0) {
      const gql = {
        query:
          'query($id: Int!) { findShowsByExternalId(service: ANILIST, serviceId: $id) { episodes { number timestamps { at type { name } } } } }',
        variables: { id: ids.anilistId },
      };
      const data = await relayJson<{
        data?: {
          findShowsByExternalId?: Array<{
            episodes?: Array<{ number?: string; timestamps?: Array<{ at: number; type?: { name?: string } }> }>;
          }>;
        };
      }>(ANIMESKIP_BASE, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Client-ID': args.animeSkipClientId,
        },
        body: JSON.stringify(gql),
      });
      const show = data?.data?.findShowsByExternalId?.[0];
      const ep = show?.episodes?.find((e) => Number(e.number) === args.episode);
      const stamps = (ep?.timestamps || []).slice().sort((a, b) => a.at - b.at);
      for (let i = 0; i < stamps.length; i++) {
        const cur = stamps[i];
        const next = stamps[i + 1];
        const mapped = mapSegmentType(cur.type?.name || '');
        if (mapped && next && next.at > cur.at + 2) {
          if (!intervals.some((x) => x.type === mapped)) {
            intervals.push({ type: mapped, startSec: cur.at, endSec: next.at, source: 'animeskip' });
          }
        }
      }
    }
  }

  return intervals.sort((a, b) => a.startSec - b.startSec);
}
