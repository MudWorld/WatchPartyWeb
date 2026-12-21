import React, { useEffect, useMemo, useState } from 'react';
import { Clock, Download, Flag, Play, X } from 'lucide-react';
import { useApp } from '../state/AppContext';
import { api } from '../core/api';
import { resolveToTmdbId } from '../core/tmdb';
import { runPluginsForMedia } from '../core/pluginRunner';
import { fetchAddonStreams } from '../core/addons';
import { rankStreams } from '../core/smartStreams';
import { MediaSummary, SourceHistoryEntry, SourceLanguageMode, StreamCandidate } from '../core/types';

interface StreamPickerModalProps {
  media: MediaSummary;
  season?: number;
  episode?: number;
  episodeTitle?: string;
  languageMode: SourceLanguageMode;
  downloadMode?: boolean;
  onSelect: (stream: StreamCandidate) => void;
  onClose: () => void;
}

export const StreamPickerModal: React.FC<StreamPickerModalProps> = ({
  media,
  season,
  episode,
  episodeTitle,
  languageMode,
  downloadMode = false,
  onSelect,
  onClose,
}) => {
  const { activeProfile, plugins, addons, notify } = useApp();
  const profileId = activeProfile?.profile_index || 1;

  const [streams, setStreams] = useState<StreamCandidate[]>([]);
  const [history, setHistory] = useState<SourceHistoryEntry[]>([]);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [loading, setLoading] = useState(true);
  const [providerFilter, setProviderFilter] = useState<string>('all');
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    let alive = true;

    void api
      .pullSourceHistory(profileId, media.id, season, episode)
      .then((h) => {
        if (alive) setHistory(h.slice(0, 3));
      })
      .catch(() => {});

    (async () => {
      try {
        const resolved = media.tmdbId
          ? { tmdbId: media.tmdbId, type: media.type }
          : await resolveToTmdbId(media.id, media.type);
        const videoId =
          media.type === 'series' && season != null && episode != null
            ? `${media.imdbId || media.id}:${season}:${episode}`
            : media.imdbId || media.id;

        const jobs: Promise<void>[] = [];

        if (resolved?.tmdbId) {
          jobs.push(
            runPluginsForMedia({
              repos: plugins,
              profileId,
              tmdbId: resolved.tmdbId,
              mediaType: media.type === 'movie' ? 'movie' : 'tv',
              season,
              episode,
              seriesKey: media.type === 'series' ? media.id : undefined,
              langMode: languageMode,
              signal: ctrl.signal,
              onProgress: ({ streams: found, done, total }) => {
                if (!alive) return;
                setProgress({ done, total });
                if (found.length) {
                  setStreams((prev) => {
                    const seen = new Set(prev.map((x) => x.url));
                    const fresh = found.filter((x) => !seen.has(x.url));
                    return fresh.length ? [...prev, ...fresh] : prev;
                  });
                }
              },
            }).then(() => {}),
          );
        }

        jobs.push(
          fetchAddonStreams(addons, media.type, videoId).then((addonStreams) => {
            if (!alive || !addonStreams.length) return;
            setStreams((prev) => {
              const seen = new Set(prev.map((x) => x.url));
              const fresh = addonStreams.filter((x) => !seen.has(x.url));
              return fresh.length ? [...prev, ...fresh] : prev;
            });
          }),
        );

        await Promise.all(jobs);
      } finally {
        if (alive) setLoading(false);
      }
    })();

    return () => {
      alive = false;
      ctrl.abort();
    };
  }, [addons, episode, languageMode, media.id, media.imdbId, media.tmdbId, media.type, plugins, profileId, season]);

  const ranked = useMemo(
    () =>
      rankStreams(streams, {
        profileId,
        seriesKey: media.type === 'series' ? media.id : undefined,
        langMode: languageMode,
      }),
    [streams, profileId, media.id, media.type, languageMode],
  );

  const providers = useMemo(() => {
    const names = new Set(ranked.map((s) => s.provider));
    return ['all', ...names];
  }, [ranked]);

  const visible = useMemo(() => {
    let list = ranked;
    if (downloadMode) {
      const mp4Only = list.filter((s) => s.format === 'MP4');
      if (mp4Only.length) list = mp4Only;
    }
    if (providerFilter !== 'all') {
      list = list.filter((s) => s.provider === providerFilter);
    }
    return list;
  }, [ranked, providerFilter, downloadMode]);

  const triggerMp4Download = async (s: StreamCandidate) => {
    setDownloadingId(s.id);
    try {
      const suffix = season != null && episode != null ? ` S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}` : '';
      const filename = `${media.title}${suffix}.mp4`;
      const ticket = await api.createStreamTicket(s.url, s.headers, filename);
      const a = document.createElement('a');
      a.href = ticket.downloadUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      notify(`Download gestartet: ${filename}`, 'ok');
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Download fehlgeschlagen', 'err');
    } finally {
      setDownloadingId(null);
    }
  };

  const reportStream = async (s: StreamCandidate) => {
    await api
      .reportBrokenStream({
        provider: s.provider,
        title: media.title,
        contentId: media.id,
        contentType: media.type,
        season: season ?? null,
        episode: episode ?? null,
        streamName: s.name,
        error: 'Vom Nutzer gemeldet (Web)',
      })
      .catch(() => {});
    notify('Defekte Quelle gemeldet – danke!', 'ok');
  };

  const findHistoryMatch = (h: SourceHistoryEntry): StreamCandidate | undefined => {
    return (
      ranked.find((s) => s.provider.toLowerCase() === h.provider.toLowerCase() && s.name === h.stream_name) ||
      ranked.find((s) => s.provider.toLowerCase() === h.provider.toLowerCase())
    );
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box" style={{ maxWidth: 640 }} onClick={(e) => e.stopPropagation()}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <div>
            <h3 style={{ margin: 0 }}>{downloadMode ? 'MP4 herunterladen' : 'Quellen wählen'}</h3>
            <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
              {media.title}
              {season != null && episode != null ? ` · S${season} F${episode}` : ''}
              {episodeTitle ? ` – ${episodeTitle}` : ''}
            </div>
          </div>
          <button className="icon-btn" onClick={onClose}><X size={18} /></button>
        </div>

        {loading && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0 12px', fontSize: 13, color: 'var(--text-muted)' }}>
            <div className="spinner" style={{ width: 18, height: 18, borderWidth: 2 }} />
            <span>
              Suche Quellen… {progress.total > 0 ? `(${progress.done}/${progress.total} Anbieter)` : ''}
            </span>
          </div>
        )}

        {/* Cross-device "Zuletzt genutzt" row */}
        {!downloadMode && history.length > 0 && (
          <div style={{ marginBottom: 14 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 5 }}>
              <Clock size={13} /> Zuletzt genutzt (alle Geräte)
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {history.map((h, i) => {
                const match = findHistoryMatch(h);
                return (
                  <button
                    key={i}
                    disabled={!match}
                    onClick={() => match && onSelect(match)}
                    className="surface"
                    style={{
                      padding: '8px 12px',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      opacity: match ? 1 : 0.45,
                      textAlign: 'left',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>{h.stream_name}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        {h.provider} · {h.device || h.platform}
                      </div>
                    </div>
                    {match && <Play size={15} color="var(--accent)" />}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {providers.length > 2 && (
          <div className="chip-row" style={{ marginBottom: 12 }}>
            {providers.map((p) => (
              <button
                key={p}
                className={`chip ${providerFilter === p ? 'active' : ''}`}
                onClick={() => setProviderFilter(p)}
              >
                {p === 'all' ? `Alle (${ranked.length})` : p}
              </button>
            ))}
          </div>
        )}

        {downloadMode && (
          <p style={{ fontSize: 12.5, color: 'var(--text-muted)', margin: '0 0 10px' }}>
            Direkt-Downloads klappen am besten bei <b>MP4</b>-Quellen (z. B. FilmFrei24, Netzkino, ARD, GUpload). Bei HLS-Streams speichert Safari die Datei nicht direkt als MP4.
          </p>
        )}

        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {visible.map((s) => (
            <div
              key={s.id}
              className="surface"
              style={{
                padding: '10px 12px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
              }}
            >
              <div
                style={{ minWidth: 0, flex: 1, cursor: 'pointer' }}
                onClick={() => (downloadMode ? void triggerMp4Download(s) : onSelect(s))}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 3 }}>
                  <span style={{ fontWeight: 700, fontSize: 14 }}>{s.name}</span>
                  <span className="tag" style={{ background: s.format === 'MP4' ? 'rgba(56,217,131,0.18)' : 'rgba(99,155,255,0.18)' }}>
                    {s.format}
                  </span>
                  {s.quality && s.quality !== s.format && <span className="tag">{s.quality}</span>}
                </div>
                {s.title && <div style={{ fontSize: 12, color: 'var(--text-muted)', wordBreak: 'break-word' }}>{s.title}</div>}
              </div>

              <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                {!downloadMode && (
                  <button className="btn btn-primary btn-sm" onClick={() => onSelect(s)}>
                    <Play size={14} fill="#fff" /> Start
                  </button>
                )}
                {s.format === 'MP4' && (
                  <button
                    className="icon-btn"
                    title="MP4 herunterladen"
                    disabled={downloadingId === s.id}
                    onClick={() => void triggerMp4Download(s)}
                  >
                    <Download size={15} />
                  </button>
                )}
                <button className="icon-btn" title="Kaputten Link melden" onClick={() => void reportStream(s)}>
                  <Flag size={14} />
                </button>
              </div>
            </div>
          ))}

          {!loading && visible.length === 0 && (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted)' }}>
              {downloadMode
                ? 'Leider keine direkte MP4-Quelle gefunden (nur HLS-Streams verfügbar).'
                : 'Keine Quellen gefunden. Versuche oben ggf. DE+EN oder EN umzuschalten.'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
