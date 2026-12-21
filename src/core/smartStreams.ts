/**
 * Port of SmartStreamSelector.kt + PartySourceMatch.kt + StreamLanguageClassifier + Teil 2/2 detection.
 * Learns per profile and per series after 20s playback, prefers MP4 over HLS, respects DE/EN/Both.
 */

import { lsGet, lsSet } from './storage';
import { PartySource, SourceLanguageMode, StreamCandidate } from './types';

export interface SeriesSourcePref {
  lastProvider?: string;
  lastFormat?: string;
  lastLanguage?: string;
  providerPlays: Record<string, number>;
  updatedMs: number;
}

export interface ProviderStat {
  plays: number;
  mp4Plays: number;
  hlsPlays: number;
  lastPlayMs: number;
  recentFailures: number;
  lastFailureMs: number;
}

export interface SourcePreferenceData {
  series: Record<string, SeriesSourcePref>;
  providers: Record<string, ProviderStat>;
}

const MP4_PATH = /\.(mp4|m4v|mkv|webm|mov|avi)(\?|#|$|\/)/i;
const HLS_PATH = /\.m3u8(\?|#|$)|\/hls\d?\/|\/master\.txt|manifest\.m3u/i;
const PART_RE = /Teil\s+(\d+)\s*\/\s*(\d+)/i;

export function classifyStreamFormat(url: string, text = '', streamType = ''): 'MP4' | 'HLS' | 'UNKNOWN' {
  const st = streamType.toLowerCase();
  if (st === 'hls' || st === 'm3u8') return 'HLS';
  if (HLS_PATH.test(url)) return 'HLS';
  if (MP4_PATH.test(url)) return 'MP4';
  if (/\bhls\b|m3u8/i.test(text)) return 'HLS';
  if (/\bmp4\b/i.test(text)) return 'MP4';
  return 'UNKNOWN';
}

export function classifyStreamLanguage(text: string): StreamCandidate['language'] {
  if (/ger(man)?[\s._-]*sub|dt\.?\s*ut|untertitel\s+deutsch|\bomu\b/i.test(text)) return 'de_sub';
  if (/deutsch|\bgerman\b|\bger\b|\(de\)|·\s*de\b/i.test(text)) return 'de';
  if (/englisch|\benglish\b|\beng\b|\(en\)|·\s*en\b/i.test(text)) return 'en';
  if (/japanisch|franz|spanisch|\bov\b/i.test(text)) return 'other';
  return 'unknown';
}

export function parsePartInfo(text: string): { part: number; total: number } | null {
  const m = text.match(PART_RE);
  if (!m) return null;
  return { part: Number(m[1]), total: Number(m[2]) };
}

export function isStreamAllowedForLanguage(stream: StreamCandidate, mode: SourceLanguageMode): boolean {
  if (mode === 'both') return true;
  if (mode === 'de') {
    if (stream.providerId.startsWith('en_')) return false;
    return stream.language !== 'en';
  }
  // English only
  if (stream.language === 'de' && !stream.providerId.startsWith('en_')) return false;
  return true;
}

function prefKey(profileId: number): string {
  return `source_prefs_v1_p${profileId}`;
}

export function loadSourcePrefs(profileId: number): SourcePreferenceData {
  return lsGet<SourcePreferenceData>(prefKey(profileId), { series: {}, providers: {} });
}

export function recordSourcePlay(profileId: number, stream: StreamCandidate, seriesKey?: string): void {
  const data = loadSourcePrefs(profileId);
  const prov = stream.provider.trim().toLowerCase();
  const now = Date.now();
  const p = data.providers[prov] || {
    plays: 0,
    mp4Plays: 0,
    hlsPlays: 0,
    lastPlayMs: 0,
    recentFailures: 0,
    lastFailureMs: 0,
  };
  p.plays += 1;
  if (stream.format === 'MP4') p.mp4Plays += 1;
  if (stream.format === 'HLS') p.hlsPlays += 1;
  p.lastPlayMs = now;
  p.recentFailures = 0;
  data.providers[prov] = p;

  if (seriesKey) {
    const s = data.series[seriesKey] || { providerPlays: {}, updatedMs: 0 };
    s.lastProvider = prov;
    s.lastFormat = stream.format;
    s.lastLanguage = stream.language;
    s.providerPlays[prov] = (s.providerPlays[prov] || 0) + 1;
    s.updatedMs = now;
    data.series[seriesKey] = s;
  }
  lsSet(prefKey(profileId), data);
}

export function recordSourceFailure(profileId: number, stream: StreamCandidate): void {
  const data = loadSourcePrefs(profileId);
  const prov = stream.provider.trim().toLowerCase();
  const p = data.providers[prov] || {
    plays: 0,
    mp4Plays: 0,
    hlsPlays: 0,
    lastPlayMs: 0,
    recentFailures: 0,
    lastFailureMs: 0,
  };
  p.recentFailures = Math.min(4, (p.recentFailures || 0) + 1);
  p.lastFailureMs = Date.now();
  data.providers[prov] = p;
  lsSet(prefKey(profileId), data);
}

function recentFailures(stat?: ProviderStat): number {
  if (!stat) return 0;
  if (Date.now() - stat.lastFailureMs > 3 * 24 * 3_600_000) return 0;
  return Math.min(4, stat.recentFailures || 0);
}

export function scoreStream(
  stream: StreamCandidate,
  opts: {
    seriesKey?: string;
    bingeGroup?: string;
    langMode: SourceLanguageMode;
    prefs: SourcePreferenceData;
  },
): number {
  const prov = stream.provider.trim().toLowerCase();
  const series = opts.seriesKey ? opts.prefs.series[opts.seriesKey] : undefined;
  const global = opts.prefs.providers[prov];
  let score = 0;

  // Browser Safari/Chrome strongly prefer MP4 & HLS; both work cleanly through our proxy
  score += stream.format === 'MP4' ? 40 : stream.format === 'UNKNOWN' ? 15 : 0;

  const preferGerman = opts.langMode !== 'en';
  if (stream.language === 'de') score += preferGerman ? 20 : -15;
  else if (stream.language === 'de_sub') score += preferGerman ? 5 : 0;
  else if (stream.language === 'en') score += preferGerman ? -25 : 20;
  else if (stream.language === 'other') score += preferGerman ? -30 : -10;

  // Quality bonus
  if (/1080p/i.test(stream.quality)) score += 10;
  else if (/720p/i.test(stream.quality)) score += 6;

  if (series) {
    if (series.lastProvider === prov) score += 120;
    score += Math.min(6, series.providerPlays[prov] || 0) * 8;
    if (series.lastFormat === stream.format) score += 15;
    if (series.lastLanguage && series.lastLanguage === stream.language) score += 20;
  }

  if (global) {
    score += Math.floor(Math.min(30, global.plays) * 1.5);
    if (global.mp4Plays > 0 && stream.format === 'MP4') score += 5;
    score -= recentFailures(global) * 20;
  }

  if (opts.bingeGroup && stream.bingeGroup === opts.bingeGroup) score += 150;
  // Split episode: always start with Teil 1, Teil 2+ plays automatically afterwards
  if (stream.partNumber && stream.partNumber > 1) score -= 500;
  return score;
}

export function rankStreams(
  streams: StreamCandidate[],
  opts: {
    profileId: number;
    seriesKey?: string;
    bingeGroup?: string;
    langMode: SourceLanguageMode;
  },
): StreamCandidate[] {
  const prefs = loadSourcePrefs(opts.profileId);
  return streams
    .filter((s) => isStreamAllowedForLanguage(s, opts.langMode))
    .map((s, idx) => ({ s, idx, sc: scoreStream(s, { ...opts, prefs }) }))
    .sort((a, b) => b.sc - a.sc || a.idx - b.idx)
    .map((x) => x.s);
}

/** Finds Teil 2/2 (next split part) matching the currently played stream */
export function findNextSplitPart(current: StreamCandidate, allStreams: StreamCandidate[]): StreamCandidate | null {
  if (!current.partNumber || !current.partTotal || current.partNumber >= current.partTotal) return null;
  const targetPart = current.partNumber + 1;
  return (
    allStreams.find(
      (s) =>
        s.providerId === current.providerId &&
        s.partNumber === targetPart &&
        s.language === current.language,
    ) ||
    allStreams.find((s) => s.partNumber === targetPart) ||
    null
  );
}

/** Port of PartySourceMatch.kt: matches the host's chosen source for guests */
export function matchPartySource(
  source: PartySource | null | undefined,
  streams: StreamCandidate[],
): StreamCandidate | null {
  if (!source) return null;
  const file = source.filename?.trim().toLowerCase();
  if (file) {
    const hit = streams.find((s) => s.filename?.trim().toLowerCase() === file);
    if (hit) return hit;
  }
  const label = source.name?.trim().toLowerCase();
  if (label) {
    const exact = streams.find((s) => s.name.trim().toLowerCase() === label);
    if (exact) return exact;
    const parts = label.split('·').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const sameProviderLang = streams.find((s) => {
        const sp = s.name.trim().toLowerCase().split('·').map((p) => p.trim()).filter(Boolean);
        return sp.length >= 2 && sp[0] === parts[0] && sp[1] === parts[1];
      });
      if (sameProviderLang) return sameProviderLang;
    }
  }
  return null;
}

export function buildPartySource(stream: StreamCandidate): PartySource {
  return {
    addon_id: stream.providerId,
    name: stream.name,
    filename: stream.filename || null,
    binge_group: stream.bingeGroup || null,
  };
}
