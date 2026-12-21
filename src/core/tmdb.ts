import { EpisodeInfo, MediaDetail, MediaSummary, MediaType } from './types';

const TMDB_BASE = 'https://api.themoviedb.org/3';
const IMG_BASE = 'https://image.tmdb.org/t/p';

let cachedKey = '';
const detailCache = new Map<string, MediaDetail>();
const imdbToTmdbCache = new Map<string, { tmdbId: number; type: MediaType } | null>();

export function setTmdbApiKey(key: string) {
  if (key && key.trim()) {
    cachedKey = key.trim();
  }
}

export function getTmdbApiKey(): string {
  return cachedKey;
}

export function tmdbImg(path?: string | null, size: 'w342' | 'w500' | 'w780' | 'w1280' | 'original' = 'w500'): string | undefined {
  if (!path) return undefined;
  if (path.startsWith('http://') || path.startsWith('https://')) return path;
  return `${IMG_BASE}/${size}${path.startsWith('/') ? path : '/' + path}`;
}

export function tmdbLangFor(mode: 'de' | 'en' | 'both'): string {
  return mode === 'en' ? 'en-US' : 'de-DE';
}

async function tmdbGet<T = Record<string, unknown>>(path: string, params: Record<string, string | number> = {}): Promise<T | null> {
  if (!cachedKey) return null;
  const qs = new URLSearchParams({ api_key: cachedKey });
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') qs.set(k, String(v));
  }
  try {
    const res = await fetch(`${TMDB_BASE}${path}?${qs.toString()}`);
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

function mapSummary(raw: Record<string, unknown>, forceType?: MediaType): MediaSummary {
  const mt: MediaType = forceType || (raw.media_type === 'movie' || raw.title ? 'movie' : 'series');
  const idNum = Number(raw.id);
  const date = String(raw.release_date || raw.first_air_date || '');
  return {
    id: `tmdb:${idNum}`,
    tmdbId: idNum,
    type: mt,
    title: String(raw.title || raw.name || raw.original_title || raw.original_name || ''),
    originalTitle: String(raw.original_title || raw.original_name || ''),
    overview: String(raw.overview || ''),
    poster: tmdbImg(raw.poster_path as string, 'w342'),
    backdrop: tmdbImg(raw.backdrop_path as string, 'w1280'),
    year: date ? date.slice(0, 4) : undefined,
    rating: typeof raw.vote_average === 'number' && raw.vote_average > 0 ? Math.round(raw.vote_average * 10) / 10 : undefined,
  };
}

export async function fetchTmdbHomeRows(langMode: 'de' | 'en' | 'both'): Promise<Array<{ id: string; title: string; items: MediaSummary[] }>> {
  if (!cachedKey) return [];
  const language = tmdbLangFor(langMode);
  const region = langMode === 'en' ? 'US' : 'DE';
  const [trendAll, popMovies, popSeries, anime, topMovies, topSeries] = await Promise.all([
    tmdbGet<{ results?: Record<string, unknown>[] }>('/trending/all/week', { language }),
    tmdbGet<{ results?: Record<string, unknown>[] }>('/movie/popular', { language, region }),
    tmdbGet<{ results?: Record<string, unknown>[] }>('/tv/popular', { language }),
    tmdbGet<{ results?: Record<string, unknown>[] }>('/discover/tv', {
      language,
      with_genres: '16',
      with_original_language: 'ja',
      sort_by: 'popularity.desc',
    }),
    tmdbGet<{ results?: Record<string, unknown>[] }>('/movie/top_rated', { language, region }),
    tmdbGet<{ results?: Record<string, unknown>[] }>('/tv/top_rated', { language }),
  ]);

  const rows: Array<{ id: string; title: string; items: MediaSummary[] }> = [];
  const add = (id: string, title: string, list?: Record<string, unknown>[], forceType?: MediaType) => {
    const items = (list || [])
      .filter((x) => x && (x.media_type !== 'person') && (x.poster_path || x.backdrop_path))
      .map((x) => mapSummary(x, forceType));
    if (items.length) rows.push({ id, title, items });
  };

  add('trending', 'Gerade angesagt', trendAll?.results);
  add('pop-movies', 'Beliebte Filme', popMovies?.results, 'movie');
  add('pop-series', 'Beliebte Serien', popSeries?.results, 'series');
  add('anime', 'Beliebte Anime', anime?.results, 'series');
  add('top-movies', 'Top bewertete Filme', topMovies?.results, 'movie');
  add('top-series', 'Top bewertete Serien', topSeries?.results, 'series');
  return rows;
}

export async function searchTmdb(query: string, langMode: 'de' | 'en' | 'both'): Promise<MediaSummary[]> {
  if (!cachedKey || !query.trim()) return [];
  const language = tmdbLangFor(langMode);
  const data = await tmdbGet<{ results?: Record<string, unknown>[] }>('/search/multi', {
    query: query.trim(),
    language,
    include_adult: 'false',
  });
  return (data?.results || [])
    .filter((r) => r.media_type === 'movie' || r.media_type === 'tv')
    .map((r) => mapSummary(r, r.media_type === 'movie' ? 'movie' : 'series'));
}

export async function resolveToTmdbId(contentId: string, typeHint?: MediaType): Promise<{ tmdbId: number; type: MediaType } | null> {
  if (!contentId) return null;
  if (contentId.startsWith('tmdb:')) {
    const n = Number(contentId.slice(5));
    if (Number.isFinite(n) && n > 0) return { tmdbId: n, type: typeHint || 'movie' };
  }
  if (/^\d+$/.test(contentId)) {
    return { tmdbId: Number(contentId), type: typeHint || 'movie' };
  }
  if (contentId.startsWith('tt')) {
    const key = `${contentId}:${typeHint || ''}`;
    if (imdbToTmdbCache.has(key)) return imdbToTmdbCache.get(key) || null;
    const found = await tmdbGet<{
      movie_results?: Array<{ id: number }>;
      tv_results?: Array<{ id: number }>;
    }>(`/find/${encodeURIComponent(contentId)}`, { external_source: 'imdb_id' });
    let hit: { tmdbId: number; type: MediaType } | null = null;
    if (typeHint === 'series' && found?.tv_results?.[0]) {
      hit = { tmdbId: found.tv_results[0].id, type: 'series' };
    } else if (typeHint === 'movie' && found?.movie_results?.[0]) {
      hit = { tmdbId: found.movie_results[0].id, type: 'movie' };
    } else if (found?.movie_results?.[0]) {
      hit = { tmdbId: found.movie_results[0].id, type: 'movie' };
    } else if (found?.tv_results?.[0]) {
      hit = { tmdbId: found.tv_results[0].id, type: 'series' };
    }
    imdbToTmdbCache.set(key, hit);
    return hit;
  }
  return null;
}

export async function fetchTmdbDetail(
  contentId: string,
  typeHint: MediaType,
  langMode: 'de' | 'en' | 'both',
): Promise<MediaDetail | null> {
  if (!cachedKey) return null;
  const resolved = await resolveToTmdbId(contentId, typeHint);
  if (!resolved) return null;
  const language = tmdbLangFor(langMode);
  const cacheKey = `${resolved.type}:${resolved.tmdbId}:${language}`;
  if (detailCache.has(cacheKey)) return detailCache.get(cacheKey)!;

  const endpoint = resolved.type === 'movie' ? `/movie/${resolved.tmdbId}` : `/tv/${resolved.tmdbId}`;
  const raw = await tmdbGet<Record<string, unknown>>(endpoint, {
    language,
    append_to_response: 'external_ids,credits,videos,images',
    include_image_language: langMode === 'en' ? 'en,null' : 'de,en,null',
  });
  if (!raw) return null;

  const ext = (raw.external_ids || {}) as Record<string, unknown>;
  const imdbId = typeof ext.imdb_id === 'string' && ext.imdb_id ? ext.imdb_id : contentId.startsWith('tt') ? contentId : undefined;
  const images = (raw.images || {}) as { logos?: Array<{ file_path: string; iso_639_1?: string }> };
  const logos = images.logos || [];
  const preferredLang = langMode === 'en' ? 'en' : 'de';
  const bestLogo =
    logos.find((l) => l.iso_639_1 === preferredLang) ||
    logos.find((l) => l.iso_639_1 === 'en') ||
    logos[0];

  const videos = ((raw.videos as { results?: Array<Record<string, unknown>> })?.results || []).filter(
    (v) => v.site === 'YouTube' && (v.type === 'Trailer' || v.type === 'Teaser'),
  );
  const trailer = videos.find((v) => v.type === 'Trailer') || videos[0];

  const credits = (raw.credits || {}) as { cast?: Array<Record<string, unknown>> };
  const cast = (credits.cast || []).slice(0, 14).map((c) => ({
    id: Number(c.id),
    name: String(c.name || ''),
    character: String(c.character || ''),
    profile: tmdbImg(c.profile_path as string, 'w342'),
  }));

  const genres = ((raw.genres as Array<{ id: number; name: string }>) || []).map((g) => g.name);
  const genreIds = ((raw.genres as Array<{ id: number }>) || []).map((g) => g.id);
  const origLang = String(raw.original_language || '').toLowerCase();
  const isAnime = genreIds.includes(16) && (origLang === 'ja' || origLang === 'zh' || origLang === 'ko');

  const seasonsRaw = (raw.seasons as Array<Record<string, unknown>>) || [];
  const seasons = seasonsRaw
    .filter((s) => Number(s.season_number) > 0 || seasonsRaw.length === 1)
    .map((s) => ({
      seasonNumber: Number(s.season_number),
      name: String(s.name || `Staffel ${s.season_number}`),
      episodeCount: Number(s.episode_count || 0),
      poster: tmdbImg(s.poster_path as string, 'w342'),
    }));

  const date = String(raw.release_date || raw.first_air_date || '');
  const runtime =
    typeof raw.runtime === 'number'
      ? raw.runtime
      : Array.isArray(raw.episode_run_time) && raw.episode_run_time.length
        ? Number(raw.episode_run_time[0])
        : undefined;

  const detail: MediaDetail = {
    id: imdbId || `tmdb:${resolved.tmdbId}`,
    tmdbId: resolved.tmdbId,
    imdbId,
    type: resolved.type,
    title: String(raw.title || raw.name || raw.original_title || raw.original_name || ''),
    originalTitle: String(raw.original_title || raw.original_name || ''),
    overview: String(raw.overview || ''),
    poster: tmdbImg(raw.poster_path as string, 'w500'),
    backdrop: tmdbImg(raw.backdrop_path as string, 'w1280'),
    logo: bestLogo ? tmdbImg(bestLogo.file_path, 'w500') : undefined,
    year: date ? date.slice(0, 4) : undefined,
    rating: typeof raw.vote_average === 'number' && raw.vote_average > 0 ? Math.round(raw.vote_average * 10) / 10 : undefined,
    genres,
    runtime,
    cast,
    trailerKey: trailer ? String(trailer.key || '') : undefined,
    status: String(raw.status || ''),
    numberOfSeasons: typeof raw.number_of_seasons === 'number' ? raw.number_of_seasons : undefined,
    numberOfEpisodes: typeof raw.number_of_episodes === 'number' ? raw.number_of_episodes : undefined,
    seasons,
    isAnime,
  };

  detailCache.set(cacheKey, detail);
  return detail;
}

export async function fetchTmdbSeason(
  tmdbId: number,
  seasonNumber: number,
  langMode: 'de' | 'en' | 'both',
): Promise<EpisodeInfo[]> {
  if (!cachedKey) return [];
  const language = tmdbLangFor(langMode);
  const raw = await tmdbGet<{ episodes?: Array<Record<string, unknown>> }>(`/tv/${tmdbId}/season/${seasonNumber}`, {
    language,
  });
  return (raw?.episodes || []).map((ep) => ({
    season: Number(ep.season_number ?? seasonNumber),
    episode: Number(ep.episode_number ?? 1),
    title: String(ep.name || `Folge ${ep.episode_number}`),
    overview: String(ep.overview || ''),
    still: tmdbImg(ep.still_path as string, 'w500'),
    airDate: ep.air_date ? String(ep.air_date) : undefined,
    runtime: typeof ep.runtime === 'number' ? ep.runtime : undefined,
  }));
}
