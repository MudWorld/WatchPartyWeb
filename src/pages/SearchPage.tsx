import React, { useEffect, useState } from 'react';
import { Search as SearchIcon, X } from 'lucide-react';
import { useApp } from '../state/AppContext';
import { searchTmdb } from '../core/tmdb';
import { MediaSummary } from '../core/types';
import { MediaCard } from '../components/MediaCard';

export const SearchPage: React.FC = () => {
  const { settings, navigate, tmdbReady } = useApp();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | 'movie' | 'series'>('all');
  const [results, setResults] = useState<MediaSummary[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      return;
    }
    let alive = true;
    const timer = window.setTimeout(async () => {
      setBusy(true);
      try {
        const hits = await searchTmdb(q, settings.sourceLanguage);
        if (alive) setResults(hits);
      } finally {
        if (alive) setBusy(false);
      }
    }, 320);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [query, settings.sourceLanguage]);

  const shown = results.filter((r) => filter === 'all' || r.type === filter);

  return (
    <div className="page-wrap">
      <div style={{ position: 'relative', maxWidth: 640, marginBottom: 16 }}>
        <SearchIcon
          size={18}
          color="var(--text-muted)"
          style={{ position: 'absolute', left: 14, top: '50%', transform: 'translateY(-50%)' }}
        />
        <input
          className="input"
          style={{ paddingLeft: 42, paddingRight: 42, fontSize: 16 }}
          placeholder="Filme, Serien oder Anime suchen…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          autoFocus
        />
        {query && (
          <button
            onClick={() => setQuery('')}
            style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }}
          >
            <X size={18} />
          </button>
        )}
      </div>

      <div className="chip-row" style={{ marginBottom: 18 }}>
        {[
          { id: 'all', label: 'Alle' },
          { id: 'movie', label: 'Filme' },
          { id: 'series', label: 'Serien & Anime' },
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

      {!tmdbReady && (
        <div className="surface" style={{ padding: 16, color: 'var(--text-muted)' }}>
          Hinweis: Kein TMDB-Schlüssel im Konto hinterlegt. Öffne Einstellungen, um die Suche zu aktivieren.
        </div>
      )}

      {busy && (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 40 }}>
          <div className="spinner" />
        </div>
      )}

      {!busy && query.trim().length >= 2 && shown.length === 0 && (
        <p style={{ color: 'var(--text-muted)' }}>Keine Treffer für „{query}“.</p>
      )}

      <div className="media-grid">
        {shown.map((item) => (
          <MediaCard
            key={`${item.type}-${item.id}`}
            item={item}
            onClick={() => navigate(`/title/${item.type}/${encodeURIComponent(item.id)}`)}
          />
        ))}
      </div>
    </div>
  );
};
