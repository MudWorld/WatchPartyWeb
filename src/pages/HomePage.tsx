import React, { useEffect, useMemo, useState } from 'react';
import { Bookmark, Check, Info, Play, Sparkles } from 'lucide-react';
import { useApp } from '../state/AppContext';
import { fetchTmdbDetail, fetchTmdbHomeRows } from '../core/tmdb';
import { fetchAddonCatalogRows } from '../core/addons';
import { MediaSummary, MediaType } from '../core/types';
import { MediaRow } from '../components/MediaRow';

export const HomePage: React.FC = () => {
  const {
    settings,
    tmdbReady,
    addons,
    watchProgress,
    library,
    friendsHome,
    navigate,
    openPlayer,
    resetProgress,
    isInLibrary,
    toggleLibrary,
  } = useApp();

  const [tmdbRows, setTmdbRows] = useState<Array<{ id: string; title: string; items: MediaSummary[] }>>([]);
  const [addonRows, setAddonRows] = useState<Array<{ id: string; title: string; items: MediaSummary[] }>>([]);
  const [cwResolved, setCwResolved] = useState<Record<string, MediaSummary>>({});
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    Promise.all([
      tmdbReady ? fetchTmdbHomeRows(settings.sourceLanguage) : Promise.resolve([]),
      fetchAddonCatalogRows(addons, 5),
    ])
      .then(([tr, ar]) => {
        if (!alive) return;
        setTmdbRows(tr);
        setAddonRows(ar);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [tmdbReady, settings.sourceLanguage, addons]);

  // Deduplicate continue watching (most recent unfinished item per content_id)
  const continueItems = useMemo(() => {
    const byId = new Map<string, (typeof watchProgress)[number]>();
    for (const p of watchProgress) {
      if (p.duration > 0 && p.position / p.duration >= 0.92) continue;
      if (p.position < 15_000) continue;
      const prev = byId.get(p.content_id);
      if (!prev || p.last_watched > prev.last_watched) {
        byId.set(p.content_id, p);
      }
    }
    return [...byId.values()].sort((a, b) => b.last_watched - a.last_watched).slice(0, 18);
  }, [watchProgress]);

  // Resolve titles/posters for Continue Watching items via TMDB or Library
  useEffect(() => {
    let alive = true;
    const missing = continueItems.filter((c) => !cwResolved[c.content_id]);
    if (!missing.length) return;
    void Promise.all(
      missing.slice(0, 12).map(async (c) => {
        const lib = library.find((l) => l.content_id === c.content_id);
        const type: MediaType = c.content_type === 'movie' ? 'movie' : 'series';
        if (tmdbReady) {
          const det = await fetchTmdbDetail(c.content_id, type, settings.sourceLanguage);
          if (det) return [c.content_id, det] as const;
        }
        if (lib) {
          return [
            c.content_id,
            {
              id: lib.content_id,
              type,
              title: lib.name,
              poster: lib.poster || undefined,
              backdrop: lib.background || undefined,
              year: lib.release_info || undefined,
            } as MediaSummary,
          ] as const;
        }
        return [c.content_id, { id: c.content_id, type, title: c.content_id } as MediaSummary] as const;
      }),
    ).then((entries) => {
      if (!alive) return;
      setCwResolved((prev) => {
        const next = { ...prev };
        for (const [k, v] of entries) next[k] = v;
        return next;
      });
    });
    return () => {
      alive = false;
    };
  }, [continueItems, cwResolved, library, settings.sourceLanguage, tmdbReady]);

  const heroItem = useMemo<MediaSummary | null>(() => {
    return tmdbRows[0]?.items?.[0] || addonRows[0]?.items?.[0] || null;
  }, [tmdbRows, addonRows]);

  const openDetail = (media: MediaSummary) => {
    navigate(`/title/${media.type}/${encodeURIComponent(media.id)}`);
  };

  return (
    <div>
      {heroItem && (
        <section className="hero">
          {(heroItem.backdrop || heroItem.poster) && (
            <img className="hero-bg" src={heroItem.backdrop || heroItem.poster} alt="" />
          )}
          <div className="hero-scrim" />
          <div className="hero-content">
            <div className="hero-meta">
              <span className="tag" style={{ background: 'var(--accent)', color: '#fff' }}>
                <Sparkles size={12} /> Tipp
              </span>
              {heroItem.year && <span>{heroItem.year}</span>}
              <span>{heroItem.type === 'movie' ? 'Film' : 'Serie'}</span>
              {heroItem.rating && <span>★ {heroItem.rating.toFixed(1)}</span>}
            </div>
            <h1 className="hero-title">{heroItem.title}</h1>
            {heroItem.overview && <p className="hero-overview">{heroItem.overview}</p>}
            <div className="hero-actions">
              <button
                className="btn btn-white"
                onClick={() => openPlayer({ media: heroItem, season: heroItem.type === 'series' ? 1 : undefined, episode: heroItem.type === 'series' ? 1 : undefined })}
              >
                <Play size={18} fill="#101218" /> Abspielen
              </button>
              <button className="btn btn-secondary" onClick={() => openDetail(heroItem)}>
                <Info size={17} /> Details
              </button>
              <button className="btn btn-secondary" onClick={() => void toggleLibrary(heroItem)}>
                {isInLibrary(heroItem.id) ? <Check size={17} /> : <Bookmark size={17} />}
                {isInLibrary(heroItem.id) ? 'Auf Merkliste' : 'Merken'}
              </button>
            </div>
          </div>
        </section>
      )}

      <div className="page-wrap">
        {continueItems.length > 0 && (
          <MediaRow
            title="Weiterschauen"
            wide
            onSelect={openDetail}
            items={continueItems.map((c) => {
              const resolved = cwResolved[c.content_id] || {
                id: c.content_id,
                type: (c.content_type === 'movie' ? 'movie' : 'series') as MediaType,
                title: c.content_id,
              };
              const pct = c.duration > 0 ? Math.round((c.position / c.duration) * 100) : 5;
              const remainMin = c.duration > c.position ? Math.max(1, Math.round((c.duration - c.position) / 60_000)) : 0;
              const sub =
                c.season != null && c.episode != null
                  ? `S${c.season} · F${c.episode}${remainMin ? ` · noch ${remainMin} Min.` : ''}`
                  : remainMin
                    ? `noch ${remainMin} Min.`
                    : 'Fortsetzen';
              return {
                media: resolved,
                subtitle: sub,
                progressPct: pct,
                onClick: () =>
                  openPlayer({
                    media: resolved,
                    season: c.season ?? undefined,
                    episode: c.episode ?? undefined,
                    startPositionSec: Math.floor(c.position / 1000),
                  }),
                onResetProgress: () => void resetProgress(c.content_id, c.season ?? undefined, c.episode ?? undefined),
              };
            })}
          />
        )}

        {friendsHome.recommended.length > 0 && (
          <MediaRow
            title="Von deinen Freunden empfohlen"
            onSelect={openDetail}
            items={friendsHome.recommended.map((r) => ({
              media: {
                id: r.media.meta_id,
                type: (r.media.meta_type === 'movie' ? 'movie' : 'series') as MediaType,
                title: r.media.title,
                poster: r.media.poster || undefined,
                backdrop: r.media.background || undefined,
              },
              badge: r.from[0],
              badgeAccent: true,
              subtitle: r.notes[0] || `Empfohlen von ${r.from.join(', ')}`,
            }))}
          />
        )}

        {friendsHome.watchlists.length > 0 && (
          <MediaRow
            title="Auf der Merkliste deiner Freunde"
            onSelect={openDetail}
            items={friendsHome.watchlists.map((w) => ({
              media: {
                id: w.media.meta_id,
                type: (w.media.meta_type === 'movie' ? 'movie' : 'series') as MediaType,
                title: w.media.title,
                poster: w.media.poster || undefined,
                backdrop: w.media.background || undefined,
              },
              subtitle: w.from.join(', '),
            }))}
          />
        )}

        {library.length > 0 && (
          <MediaRow
            title="Deine Merkliste"
            onSelect={openDetail}
            items={library.slice(0, 20).map((l) => ({
              media: {
                id: l.content_id,
                type: (l.content_type === 'movie' ? 'movie' : 'series') as MediaType,
                title: l.name,
                poster: l.poster || undefined,
                backdrop: l.background || undefined,
                year: l.release_info || undefined,
                rating: l.imdb_rating || undefined,
              },
            }))}
          />
        )}

        {addonRows.map((row) => (
          <MediaRow
            key={row.id}
            title={row.title}
            onSelect={openDetail}
            items={row.items.map((media) => ({ media }))}
          />
        ))}

        {tmdbRows.map((row) => (
          <MediaRow
            key={row.id}
            title={row.title}
            onSelect={openDetail}
            items={row.items.map((media) => ({ media }))}
          />
        ))}

        {loading && !tmdbRows.length && !addonRows.length && (
          <div style={{ display: 'flex', justifyContent: 'center', padding: 60 }}>
            <div className="spinner" />
          </div>
        )}
      </div>
    </div>
  );
};
