import React, { useMemo, useState } from 'react';
import { Dices, Play, X } from 'lucide-react';
import { useApp } from '../state/AppContext';
import { LibraryItem, MediaSummary, MediaType } from '../core/types';
import { MediaCard } from '../components/MediaCard';

export const LibraryPage: React.FC = () => {
  const { library, isWatched, navigate, openPlayer } = useApp();
  const [filter, setFilter] = useState<'all' | 'movie' | 'series'>('all');
  const [randomPicks, setRandomPicks] = useState<LibraryItem[] | null>(null);

  const items = useMemo(
    () =>
      library.filter((l) => {
        if (filter === 'all') return true;
        return filter === 'movie' ? l.content_type === 'movie' : l.content_type !== 'movie';
      }),
    [library, filter],
  );

  const pickRandom = () => {
    if (!items.length) return;
    // Prefer unwatched items first (just like PC 0.2.24 / Apple TV / Android TV)
    const unwatched = items.filter((l) => !isWatched(l.content_id));
    const pool = [...(unwatched.length ? unwatched : items)];
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    setRandomPicks(pool.slice(0, 4));
  };

  const toSummary = (l: LibraryItem): MediaSummary => ({
    id: l.content_id,
    type: (l.content_type === 'movie' ? 'movie' : 'series') as MediaType,
    title: l.name,
    poster: l.poster || undefined,
    backdrop: l.background || undefined,
    year: l.release_info || undefined,
    rating: l.imdb_rating || undefined,
  });

  return (
    <div className="page-wrap">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
        <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800 }}>Merkliste ({items.length})</h1>
        <button className="btn btn-secondary btn-sm" disabled={!items.length} onClick={pickRandom}>
          <Dices size={16} /> Zufälliger Titel
        </button>
      </div>

      <div className="chip-row" style={{ marginBottom: 18 }}>
        {[
          { id: 'all', label: 'Alle' },
          { id: 'movie', label: 'Filme' },
          { id: 'series', label: 'Serien' },
        ].map((c) => (
          <button
            key={c.id}
            className={`chip ${filter === c.id ? 'active' : ''}`}
            onClick={() => setFilter(c.id as 'all' | 'movie' | 'series')}
          >
            {c.label}
          </button>
        ))}
      </div>

      {items.length === 0 ? (
        <div className="surface" style={{ padding: 28, textAlign: 'center', color: 'var(--text-muted)' }}>
          Deine Merkliste ist noch leer. Tippe bei einem Film oder einer Serie auf „Merken“.
        </div>
      ) : (
        <div className="media-grid">
          {items.map((l) => {
            const media = toSummary(l);
            return (
              <MediaCard
                key={`${l.content_type}-${l.content_id}`}
                item={media}
                onClick={() => navigate(`/title/${media.type}/${encodeURIComponent(media.id)}`)}
              />
            );
          })}
        </div>
      )}

      {randomPicks && randomPicks.length > 0 && (
        <div className="modal-backdrop" onClick={() => setRandomPicks(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                <Dices size={20} color="var(--accent)" /> Was schauen wir heute?
              </h3>
              <button className="icon-btn" onClick={() => setRandomPicks(null)}><X size={18} /></button>
            </div>

            {(() => {
              const main = toSummary(randomPicks[0]);
              return (
                <div className="surface" style={{ padding: 14, display: 'flex', gap: 14, marginBottom: 14 }}>
                  {main.poster && (
                    <img src={main.poster} alt="" style={{ width: 92, borderRadius: 10, objectFit: 'cover' }} />
                  )}
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 6 }}>{main.title}</div>
                    <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 12 }}>
                      {main.year} · {main.type === 'movie' ? 'Film' : 'Serie'}
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          setRandomPicks(null);
                          openPlayer({
                            media: main,
                            season: main.type === 'series' ? 1 : undefined,
                            episode: main.type === 'series' ? 1 : undefined,
                          });
                        }}
                      >
                        <Play size={15} fill="#fff" /> Abspielen
                      </button>
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          setRandomPicks(null);
                          navigate(`/title/${main.type}/${encodeURIComponent(main.id)}`);
                        }}
                      >
                        Details
                      </button>
                    </div>
                  </div>
                </div>
              );
            })()}

            {randomPicks.length > 1 && (
              <>
                <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 8 }}>3 weitere Vorschläge</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, marginBottom: 14 }}>
                  {randomPicks.slice(1).map((alt) => {
                    const m = toSummary(alt);
                    return (
                      <div
                        key={alt.content_id}
                        style={{ cursor: 'pointer' }}
                        onClick={() => {
                          setRandomPicks(null);
                          navigate(`/title/${m.type}/${encodeURIComponent(m.id)}`);
                        }}
                      >
                        <div className="card-poster">
                          {m.poster ? <img src={m.poster} alt="" /> : <div className="card-fallback">{m.title}</div>}
                        </div>
                        <div className="card-title">{m.title}</div>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn btn-secondary btn-sm" onClick={pickRandom}>
                <Dices size={15} /> Neu würfeln
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
