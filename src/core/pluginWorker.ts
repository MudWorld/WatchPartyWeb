/**
 * Dedicated Web Worker that executes nuvio-german-providers ES2017 CJS plugins live in the browser!
 * - Supplies require('cheerio') and require('crypto-js') natively.
 * - Routes external HTTP requests through WatchParty's authenticated /v1/web/fetch relay so CORS,
 *   Referer/User-Agent headers, IP-bound hoster tokens, and CUII DNS work seamlessly on Safari & Desktop.
 * - Routes sync.mudworld.space/v1/links directly same-origin!
 */

import * as cheerio from 'cheerio';
import CryptoJS from 'crypto-js';

interface WorkerJob {
  jobId: string;
  providerId: string;
  providerName: string;
  code: string;
  tmdbId: string;
  mediaType: 'movie' | 'tv';
  season?: number;
  episode?: number;
  accessToken: string;
  origin: string;
  tmdbApiKey?: string;
}

interface RawPluginStream {
  name?: string;
  title?: string;
  url?: string;
  quality?: string;
  headers?: Record<string, string>;
  subtitles?: Array<{ url: string; lang: string; label?: string }>;
}

function makeProxiedFetch(accessToken: string, origin: string) {
  return async function proxiedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method || 'GET').toUpperCase();
    const hdrs: Record<string, string> = {};
    if (init?.headers) {
      if (init.headers instanceof Headers) {
        init.headers.forEach((v, k) => {
          hdrs[k] = v;
        });
      } else if (Array.isArray(init.headers)) {
        for (const [k, v] of init.headers) hdrs[k] = v;
      } else {
        Object.assign(hdrs, init.headers);
      }
    }

    // Same-origin link cache (sync.mudworld.space/v1/links*) runs directly against our server
    if (
      rawUrl.startsWith(`${origin}/v1/links`) ||
      rawUrl.startsWith('https://sync.mudworld.space/v1/links')
    ) {
      const localPath = rawUrl.replace(/^https:\/\/sync\.mudworld\.space/, origin);
      return fetch(localPath, {
        method,
        headers: {
          ...(hdrs['Content-Type'] || hdrs['content-type'] ? { 'Content-Type': hdrs['Content-Type'] || hdrs['content-type'] } : {}),
        },
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
    }

    const relayRes = await fetch(`${origin}/v1/web/fetch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({
        url: rawUrl,
        method,
        headers: hdrs,
        body: typeof init?.body === 'string' ? init.body : undefined,
        redirect: init?.redirect === 'manual' ? 'manual' : 'follow',
        timeout: 15,
      }),
    });

    if (!relayRes.ok) {
      return new Response('', { status: relayRes.status });
    }
    const data = await relayRes.json();
    const respHeaders = new Headers();
    if (data.headers && typeof data.headers === 'object') {
      for (const [k, v] of Object.entries(data.headers)) {
        if (Array.isArray(v)) {
          v.forEach((item) => respHeaders.append(k, String(item)));
        } else if (v != null) {
          respHeaders.set(k, String(v));
        }
      }
    }
    const text = typeof data.text === 'string' ? data.text : '';
    const status = Number(data.status) || 200;
    const response = new Response(status === 204 || status === 304 ? null : text, {
      status: status >= 200 && status <= 599 ? status : 200,
      headers: respHeaders,
    });
    Object.defineProperty(response, 'url', { value: data.url || rawUrl, configurable: true });
    return response;
  };
}

function customRequire(mod: string) {
  if (mod === 'cheerio' || mod === 'cheerio-without-node-native') {
    return Object.assign({}, cheerio, { default: cheerio });
  }
  if (mod === 'crypto-js') return CryptoJS;
  throw new Error(`Unsupported plugin module: ${mod}`);
}

self.onmessage = async (event: MessageEvent<WorkerJob>) => {
  const job = event.data;
  try {
    if (job.tmdbApiKey) {
      (globalThis as unknown as Record<string, unknown>).TMDB_API_KEY = job.tmdbApiKey;
    }
    const proxiedFetch = makeProxiedFetch(job.accessToken, job.origin);
    const mod: { exports: { getStreams?: (tmdbId: string, type: string, season?: number, episode?: number) => Promise<RawPluginStream[]> } } = {
      exports: {},
    };
    const fn = new Function('require', 'module', 'exports', 'fetch', 'console', job.code);
    const silentConsole = {
      log: () => {},
      warn: () => {},
      error: () => {},
      debug: () => {},
    };
    fn(customRequire, mod, mod.exports, proxiedFetch, silentConsole);
    if (typeof mod.exports?.getStreams !== 'function') {
      self.postMessage({ jobId: job.jobId, providerId: job.providerId, streams: [], error: 'getStreams missing' });
      return;
    }

    const timeoutPromise = new Promise<RawPluginStream[]>((_, reject) =>
      setTimeout(() => reject(new Error('timeout')), 29_000),
    );
    const raw = await Promise.race([
      mod.exports.getStreams(String(job.tmdbId), job.mediaType, job.season, job.episode),
      timeoutPromise,
    ]);
    const valid = (Array.isArray(raw) ? raw : []).filter(
      (s) => s && typeof s.url === 'string' && /^https?:\/\//i.test(s.url.trim()),
    );
    self.postMessage({ jobId: job.jobId, providerId: job.providerId, streams: valid });
  } catch (err) {
    self.postMessage({
      jobId: job.jobId,
      providerId: job.providerId,
      streams: [],
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
