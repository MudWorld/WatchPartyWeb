/**
 * Main-thread orchestrator for nuvio-german-providers:
 * - Loads manifest.json from GitHub Pages (or any synced plugin repo URL), auto-refreshes every 30 min.
 * - Executes matching providers in parallel inside a Web Worker pool (4 concurrent workers for smooth Safari mobile RAM).
 * - Filters providers by media type (movie/tv) and active language mode (DE / EN / Both).
 */

import { api } from './api';
import { getTmdbApiKey } from './tmdb';
import { PluginRepoEntry, SourceLanguageMode, StreamCandidate } from './types';
import { classifyStreamFormat, classifyStreamLanguage, loadSourcePrefs, parsePartInfo } from './smartStreams';
import PluginWorker from './pluginWorker?worker';

export const DEFAULT_PLUGIN_MANIFEST = 'https://mudworld.github.io/nuvio-german-providers/manifest.json';
const REFRESH_INTERVAL_MS = 30 * 60 * 1000;

export interface PluginScraperMeta {
  id: string;
  name: string;
  description?: string;
  version?: string;
  filename: string;
  supportedTypes?: string[];
  contentLanguage?: string[];
  formats?: string[];
  logo?: string;
  disabled?: boolean;
  repoBaseUrl: string;
  testCase?: { tmdb: string; type: 'movie' | 'tv'; season?: number; episode?: number; title?: string };
}

export interface LoadedPluginManifest {
  id: string;
  name: string;
  version: string;
  manifestUrl: string;
  fetchedAt: number;
  scrapers: PluginScraperMeta[];
}

const manifestCache = new Map<string, LoadedPluginManifest>();
const codeCache = new Map<string, { code: string; fetchedAt: number }>();

function baseUrlOf(manifestUrl: string): string {
  return manifestUrl.replace(/\/[^/]*$/, '/');
}

export async function loadPluginManifests(repos: PluginRepoEntry[], force = false): Promise<LoadedPluginManifest[]> {
  const urls = repos.filter((r) => r.enabled).map((r) => r.url);
  if (!urls.length) urls.push(DEFAULT_PLUGIN_MANIFEST);
  const unique = [...new Set(urls)];
  const now = Date.now();
  const results: LoadedPluginManifest[] = [];

  await Promise.all(
    unique.map(async (manifestUrl) => {
      const cached = manifestCache.get(manifestUrl);
      if (!force && cached && now - cached.fetchedAt < REFRESH_INTERVAL_MS) {
        results.push(cached);
        return;
      }
      try {
        // GitHub Pages supports CORS directly, fallback to relay if needed
        let text = '';
        try {
          const direct = await fetch(manifestUrl, { cache: 'no-cache' });
          if (direct.ok) text = await direct.text();
        } catch {
          // fallback to relay
        }
        if (!text) {
          const relayed = await api.proxyFetch({ url: manifestUrl, method: 'GET', timeout: 12 });
          if (relayed.ok && relayed.text) text = relayed.text;
        }
        if (!text) return;
        const parsed = JSON.parse(text);
        const base = baseUrlOf(manifestUrl);
        const scrapers: PluginScraperMeta[] = (parsed.scrapers || [])
          .filter((s: Record<string, unknown>) => s && !s.disabled && s.filename)
          .map((s: Record<string, unknown>) => ({
            id: String(s.id || ''),
            name: String(s.name || s.id || ''),
            description: s.description ? String(s.description) : undefined,
            version: s.version ? String(s.version) : parsed.version,
            filename: String(s.filename),
            supportedTypes: Array.isArray(s.supportedTypes) ? s.supportedTypes.map(String) : ['movie', 'tv'],
            contentLanguage: Array.isArray(s.contentLanguage) ? s.contentLanguage.map(String) : ['de'],
            formats: Array.isArray(s.formats) ? s.formats.map(String) : undefined,
            logo: s.logo ? String(s.logo) : undefined,
            repoBaseUrl: base,
            testCase: s.testCase as PluginScraperMeta['testCase'],
          }));
        const loaded: LoadedPluginManifest = {
          id: String(parsed.id || manifestUrl),
          name: String(parsed.name || 'Plugins'),
          version: String(parsed.version || '1.0'),
          manifestUrl,
          fetchedAt: now,
          scrapers,
        };
        manifestCache.set(manifestUrl, loaded);
        results.push(loaded);
      } catch {
        if (cached) results.push(cached);
      }
    }),
  );

  return results;
}

async function fetchScraperCode(scraper: PluginScraperMeta): Promise<string | null> {
  const url = `${scraper.repoBaseUrl}${scraper.filename}`;
  const cached = codeCache.get(url);
  if (cached && Date.now() - cached.fetchedAt < REFRESH_INTERVAL_MS) return cached.code;
  try {
    let text = '';
    try {
      const direct = await fetch(url, { cache: 'no-cache' });
      if (direct.ok) text = await direct.text();
    } catch {
      // fallback
    }
    if (!text) {
      const relayed = await api.proxyFetch({ url, method: 'GET', timeout: 12 });
      if (relayed.ok && relayed.text) text = relayed.text;
    }
    if (!text) return null;
    codeCache.set(url, { code: text, fetchedAt: Date.now() });
    return text;
  } catch {
    return null;
  }
}

function scraperMatchesLanguage(scraper: PluginScraperMeta, langMode: SourceLanguageMode): boolean {
  if (langMode === 'both') return true;
  const langs = (scraper.contentLanguage || ['de']).map((l) => l.toLowerCase());
  if (langMode === 'de') return langs.includes('de') && !scraper.id.startsWith('en_');
  return langs.includes('en') || scraper.id.startsWith('en_');
}

function runOneInWorker(
  scraper: PluginScraperMeta,
  code: string,
  tmdbId: string,
  mediaType: 'movie' | 'tv',
  season: number | undefined,
  episode: number | undefined,
  accessToken: string,
  signal?: AbortSignal,
): Promise<StreamCandidate[]> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve([]);
    const worker = new PluginWorker();
    const jobId = `${scraper.id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    let settled = false;

    const finish = (list: StreamCandidate[]) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      try {
        worker.terminate();
      } catch {
        // ignore
      }
      resolve(list);
    };

    const onAbort = () => finish([]);
    signal?.addEventListener('abort', onAbort);

    const timer = window.setTimeout(() => finish([]), 31_000);

    worker.onmessage = (ev: MessageEvent) => {
      window.clearTimeout(timer);
      const raw = Array.isArray(ev.data?.streams) ? ev.data.streams : [];
      const mapped: StreamCandidate[] = raw.map((s: Record<string, unknown>, idx: number) => {
        const url = String(s.url || '').trim();
        const name = String(s.name || scraper.name);
        const title = String(s.title || '');
        const text = `${name} ${title}`;
        const format = classifyStreamFormat(url, text, String(s.quality || ''));
        const language = classifyStreamLanguage(text);
        const part = parsePartInfo(text);
        const headers = s.headers && typeof s.headers === 'object' ? (s.headers as Record<string, string>) : undefined;
        return {
          id: `plg:${scraper.id}:${idx}:${url.slice(-24)}`,
          name,
          title,
          description: title,
          url,
          headers,
          provider: scraper.name,
          providerId: scraper.id,
          quality: String(s.quality || (format === 'HLS' ? 'HLS' : 'MP4')),
          format,
          language,
          isDirect: true,
          partNumber: part?.part,
          partTotal: part?.total,
          subtitles: Array.isArray(s.subtitles)
            ? (s.subtitles as Array<{ url: string; lang: string; label?: string }>)
            : undefined,
        };
      });
      finish(mapped);
    };

    worker.onerror = () => {
      window.clearTimeout(timer);
      finish([]);
    };

    worker.postMessage({
      jobId,
      providerId: scraper.id,
      providerName: scraper.name,
      code,
      tmdbId,
      mediaType,
      season,
      episode,
      accessToken,
      origin: window.location.origin,
      tmdbApiKey: getTmdbApiKey(),
    });
  });
}

export async function runPluginsForMedia(args: {
  repos: PluginRepoEntry[];
  profileId: number;
  tmdbId: number;
  mediaType: 'movie' | 'tv';
  season?: number;
  episode?: number;
  seriesKey?: string;
  langMode: SourceLanguageMode;
  signal?: AbortSignal;
  onProgress?: (update: { provider: PluginScraperMeta; streams: StreamCandidate[]; done: number; total: number }) => void;
}): Promise<StreamCandidate[]> {
  const token = api.getAccessToken();
  if (!token) return [];

  const manifests = await loadPluginManifests(args.repos);
  const allScrapers = manifests.flatMap((m) => m.scrapers);
  const matching = allScrapers.filter((s) => {
    const types = s.supportedTypes || ['movie', 'tv'];
    const typeOk = args.mediaType === 'movie' ? types.includes('movie') : types.includes('tv') || types.includes('series');
    return typeOk && scraperMatchesLanguage(s, args.langMode);
  });

  // Sort by learned preference order so the user's favorite provider answers FIRST!
  const prefs = loadSourcePrefs(args.profileId);
  const seriesLast = args.seriesKey ? prefs.series[args.seriesKey]?.lastProvider : undefined;
  matching.sort((a, b) => {
    const aKey = a.name.toLowerCase();
    const bKey = b.name.toLowerCase();
    if (seriesLast) {
      if (aKey === seriesLast && bKey !== seriesLast) return -1;
      if (bKey === seriesLast && aKey !== seriesLast) return 1;
    }
    const aPlays = prefs.providers[aKey]?.plays || 0;
    const bPlays = prefs.providers[bKey]?.plays || 0;
    return bPlays - aPlays;
  });

  const allStreams: StreamCandidate[] = [];
  let done = 0;
  const total = matching.length;
  const concurrency = 4; // Safari mobile friendly
  let cursor = 0;

  async function workerLoop() {
    while (cursor < matching.length && !args.signal?.aborted) {
      const scraper = matching[cursor++];
      const code = await fetchScraperCode(scraper);
      const found = code
        ? await runOneInWorker(
            scraper,
            code,
            String(args.tmdbId),
            args.mediaType,
            args.season,
            args.episode,
            token!,
            args.signal,
          )
        : [];
      done++;
      allStreams.push(...found);
      args.onProgress?.({ provider: scraper, streams: found, done, total });
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, matching.length)) }, workerLoop));
  return allStreams;
}

export async function testSinglePlugin(scraper: PluginScraperMeta): Promise<{ ok: boolean; count: number; ms: number; sample?: string }> {
  const token = api.getAccessToken();
  if (!token || !scraper.testCase) return { ok: false, count: 0, ms: 0 };
  const t0 = performance.now();
  const code = await fetchScraperCode(scraper);
  if (!code) return { ok: false, count: 0, ms: Math.round(performance.now() - t0) };
  const found = await runOneInWorker(
    scraper,
    code,
    scraper.testCase.tmdb,
    scraper.testCase.type,
    scraper.testCase.season,
    scraper.testCase.episode,
    token,
  );
  return {
    ok: found.length > 0,
    count: found.length,
    ms: Math.round(performance.now() - t0),
    sample: found[0]?.name,
  };
}
