import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Bookmark,
  Check,
  Dices,
  Download,
  Eye,
  Film,
  ListVideo,
  Play,
  RotateCcw,
  Send,
  Smartphone,
  Star,
  Users,
  X,
} from 'lucide-react';
import { useApp } from '../state/AppContext';
import { fetchTmdbDetail, fetchTmdbSeason } from '../core/tmdb';
import { fetchAddonMetaFallback } from '../core/addons';
import { resolveAnimeIds } from '../core/skipIntro';
import { api } from '../core/api';
import { EpisodeInfo, MediaDetail, MediaType, PartyMedia, SourceLanguageMode, StreamCandidate } from '../core/types';
import { isPartyHost } from '../core/partySync';
import { StreamPickerModal } from '../components/StreamPickerModal';

interface DetailPageProps {
  mediaType: MediaType;
  contentId: string;
}

export const DetailPage: React.FC<DetailPageProps> = ({ mediaType, contentId }) => {
  const {
    settings,
    addons,
    watchProgress,
    isWatched,
    markWatched,
    resetProgress,
    isInLibrary,
    toggleLibrary,
    openPlayer,
    navigate,
    party,
    createParty,
    partyMoveMedia,
    friendsState,
    remoteDevices,
    sendRemoteCommand,
    notify,
    activeProfile,
  } = useApp();

  const [langOverride, setLangOverride] = useState<SourceLanguageMode | null>(null);
  const effectiveLang = langOverride || settings.sourceLanguage;

  const [detail, setDetail] = useState<MediaDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [season, setSeason] = useState(1);
  const [episodes, setEpisodes] = useState<EpisodeInfo[]>([]);
  const [fillerMap, setFillerMap] = useState<Record<number, 'filler' | 'recap'>>({});
  const [trailerOpen, setTrailerOpen] = useState(false);

  const [pickerTarget, setPickerTarget] = useState<{
    season?: number;
    episode?: number;
    episodeTitle?: string;
    downloadOnly?: boolean;
  } | null>(null);

  const [recommendOpen, setRecommendOpen] = useState<'recommend' | 'shared' | null>(null);
  const [selectedFriends, setSelectedFriends] = useState<string[]>([]);
  const [recommendNote, setRecommendNote] = useState('');

  useEffect(() => {
    let alive = true;
    setLoading(true);
    (async () => {
      let d = await fetchTmdbDetail(contentId, mediaType, effectiveLang);
      if (!d) {
        d = await fetchAddonMetaFallback(addons, contentId, mediaType);
      }
      if (!alive) return;
      setDetail(d);
      if (d?.seasons?.length) {
        const firstValid = d.seasons.find((s) => s.seasonNumber >= 1) || d.seasons[0];
        // Jump to season of latest watch progress if present
        const latestProg = watchProgress
          .filter((p) => p.content_id === (d?.id || contentId) && p.season != null)
          .sort((a, b) => b.last_watched - a.last_watched)[0];
        setSeason(latestProg?.season || firstValid.seasonNumber);
      }
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [contentId, mediaType, effectiveLang, addons]);

  // Load episodes for selected season
  useEffect(() => {
    if (!detail || detail.type !== 'series') return;
    const preloaded = detail.seasons?.find((s) => s.seasonNumber === season)?.episodes;
    if (preloaded?.length) {
      setEpisodes(preloaded);
      return;
    }
    if (!detail.tmdbId) return;
    let alive = true;
    void fetchTmdbSeason(detail.tmdbId, season, effectiveLang).then((eps) => {
      if (alive) setEpisodes(eps);
    });
    return () => {
      alive = false;
    };
  }, [detail, season, effectiveLang]);

  // Load Anime Filler badges
  useEffect(() => {
    if (!detail || detail.type !== 'series' || !detail.isAnime || !settings.showFillerBadges) {
      setFillerMap({});
      return;
    }
    let alive = true;
    (async () => {
      const ids = await resolveAnimeIds(detail.imdbId, detail.tmdbId);
      const data: { filler?: number[]; recap?: number[]; episodes?: Record<string, string> } = await api
        .getAnimeFiller(ids.malId, detail.originalTitle || detail.title)
        .catch(() => ({}));
      if (!alive) return;
      const map: Record<number, 'filler' | 'recap'> = {};
      for (const n of data.filler || []) map[Number(n)] = 'filler';
      for (const n of data.recap || []) map[Number(n)] = 'recap';
      if (data.episodes) {
        for (const [k, v] of Object.entries(data.episodes)) {
          const low = String(v).toLowerCase();
          if (low.includes('filler')) map[Number(k)] = 'filler';
          else if (low.includes('recap')) map[Number(k)] = 'recap';
        }
      }
      setFillerMap(map);
    })();
    return () => {
      alive = false;
    };
  }, [detail, settings.showFillerBadges]);

  const canonicalId = detail?.id || contentId;

  const latestProgress = useMemo(() => {
    return watchProgress
      .filter((p) => p.content_id === canonicalId || p.content_id === contentId)
      .sort((a, b) => b.last_watched - a.last_watched)[0];
  }, [watchProgress, canonicalId, contentId]);

  const progressForEpisode = (s: number, e: number) =>
    watchProgress.find((p) => (p.content_id === canonicalId || p.content_id === contentId) && p.season === s && p.episode === e);

  const buildPartyMedia = (s?: number, e?: number, epTitle?: string): PartyMedia => ({
    type: detail?.type || mediaType,
    meta_id: canonicalId,
    meta_type: detail?.type || mediaType,
    video_id: s != null && e != null ? `${canonicalId}:${s}:${e}` : canonicalId,
    season: s ?? null,
    episode: e ?? null,
    title: detail?.title || contentId,
    episode_title: epTitle ?? null,
    description: detail?.overview || null,
    poster: detail?.poster || null,
    background: detail?.backdrop || null,
    logo: detail?.logo || null,
  });

  const startPlayback = (s?: number, e?: number, epTitle?: string, startSec?: number, preselected?: StreamCandidate) => {
    if (!detail) return;
    if (party && isPartyHost(party)) {
      void partyMoveMedia(buildPartyMedia(s, e, epTitle), (startSec || 0) * 1000);
    }
    openPlayer({
      media: detail,
      season: s,
      episode: e,
      episodeTitle: epTitle,
      episodes: detail.type === 'series' ? episodes : undefined,
      startPositionSec: startSec,
      languageOverride: langOverride || undefined,
      preselectedStream: preselected,
    });
  };

  const handlePrimaryPlay = () => {
    if (!detail) return;
    if (detail.type === 'movie') {
      const startSec = latestProgress && latestProgress.duration > 0 && latestProgress.position / latestProgress.duration < 0.92
        ? Math.floor(latestProgress.position / 1000)
        : 0;
      startPlayback(undefined, undefined, undefined, startSec);
      return;
    }
    const s = latestProgress?.season || episodes[0]?.season || season;
    const e = latestProgress?.episode || episodes[0]?.episode || 1;
    const ep = episodes.find((x) => x.season === s && x.episode === e);
    const startSec =
      latestProgress && latestProgress.season === s && latestProgress.episode === e && latestProgress.duration > 0 && latestProgress.position / latestProgress.duration < 0.92
        ? Math.floor(latestProgress.position / 1000)
        : 0;
    startPlayback(s, e, ep?.title, startSec);
  };

  const handleShuffleEpisode = () => {
    if (!episodes.length) return;
    const pool = settings.skipFillerEpisodes
      ? episodes.filter((ep) => !fillerMap[ep.episode])
      : episodes;
    const list = pool.length ? pool : episodes;
    const pick = list[Math.floor(Math.random() * list.length)];
    notify(`Zufall: S${pick.season} · F${pick.episode} – ${pick.title}`);
    startPlayback(pick.season, pick.episode, pick.title, 0);
  };

  const handleStartWatchParty = async () => {
    if (!detail) return;
    const s = detail.type === 'series' ? latestProgress?.season || episodes[0]?.season || season : undefined;
    const e = detail.type === 'series' ? latestProgress?.episode || episodes[0]?.episode || 1 : undefined;
    const ep = episodes.find((x) => x.season === s && x.episode === e);
    const pm = buildPartyMedia(s, e, ep?.title);
    if (party && isPartyHost(party)) {
      await partyMoveMedia(pm, 0);
    } else {
      await createParty(pm);
    }
    startPlayback(s, e, ep?.title, 0);
  };

  const submitRecommend = async () => {
    if (!detail || !selectedFriends.length || !recommendOpen) return;
    const pm = buildPartyMedia();
    if (recommendOpen === 'recommend') {
      await api.friendsRecommend(selectedFriends, pm, recommendNote).catch(() => {});
      notify('Empfehlung an Freunde geschickt!', 'ok');
    } else {
      await api.friendsSharedAdd(selectedFriends, pm).catch(() => {});
      notify('Auf die gemeinsame Merkliste gesetzt!', 'ok');
    }
    setRecommendOpen(null);
    setSelectedFriends([]);
    setRecommendNote('');
  };

  if (loading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: 80 }}>
        <div className="spinner" />
      </div>
    );
  }

  if (!detail) {
    return (
      <div className="page-wrap">
        <button className="btn btn-secondary btn-sm" onClick={() => navigate('/')}>
          <ArrowLeft size={16} /> Zurück
        </button>
        <p style={{ marginTop: 18, color: 'var(--text-muted)' }}>Titel konnte nicht geladen werden.</p>
      </div>
    );
  }

  const movieWatched = detail.type === 'movie' && isWatched(canonicalId);

  return (
    <div>
      {/* Hero Backdrop */}
      <section className="hero" style={{ minHeight: 420 }}>
        {(detail.backdrop || detail.poster) && (
          <img className="hero-bg" src={detail.backdrop || detail.poster} alt="" />
        )}
        <div className="hero-scrim" />
        <div className="hero-content">
          <button
            className="btn btn-secondary btn-sm"
            style={{ marginBottom: 16 }}
            onClick={() => window.history.back()}
          >
            <ArrowLeft size={16} /> Zurück
          </button>

          <div className="detail-hero-grid">
            {detail.poster && (
              <div className="detail-poster-desktop">
                <img src={detail.poster} alt={detail.title} />
              </div>
            )}
            <div style={{ flex: 1, minWidth: 0 }}>
              {detail.logo ? (
                <img
                  src={detail.logo}
                  alt={detail.title}
                  style={{ maxHeight: 86, maxWidth: 'min(80vw, 420px)', objectFit: 'contain', marginBottom: 14 }}
                />
              ) : (
                <h1 className="hero-title">{detail.title}</h1>
              )}

              <div className="hero-meta">
                {detail.year && <span>{detail.year}</span>}
                {detail.runtime && <span>{detail.runtime} Min.</span>}
                {detail.rating && (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, color: '#ffd166' }}>
                    <Star size={14} fill="#ffd166" /> {detail.rating.toFixed(1)}
                  </span>
                )}
                {detail.genres?.slice(0, 4).map((g) => (
                  <span key={g} className="tag">{g}</span>
                ))}
              </div>

              {detail.overview && <p className="hero-overview" style={{ WebkitLineClamp: 5 }}>{detail.overview}</p>}

              {/* Primary Action Bar */}
              <div className="hero-actions" style={{ marginBottom: 14 }}>
            <button className="btn btn-white" onClick={handlePrimaryPlay}>
              <Play size={18} fill="#101218" />
              {latestProgress && latestProgress.position > 15_000
                ? detail.type === 'series' && latestProgress.season && latestProgress.episode
                  ? `Weiter · S${latestProgress.season} F${latestProgress.episode}`
                  : 'Weiterschauen'
                : 'Abspielen'}
            </button>

            <button
              className="btn btn-secondary"
              onClick={() =>
                setPickerTarget({
                  season: detail.type === 'series' ? latestProgress?.season || season : undefined,
                  episode: detail.type === 'series' ? latestProgress?.episode || episodes[0]?.episode || 1 : undefined,
                  episodeTitle: episodes.find((x) => x.episode === (latestProgress?.episode || 1))?.title,
                })
              }
            >
              <ListVideo size={17} /> Quellen wählen
            </button>

            <button className="btn btn-primary" onClick={() => void handleStartWatchParty()}>
              <Users size={17} /> Watch Party
            </button>

            <button className="btn btn-secondary" onClick={() => void toggleLibrary(detail)}>
              {isInLibrary(canonicalId) ? <Check size={17} /> : <Bookmark size={17} />}
              {isInLibrary(canonicalId) ? 'Gemerkt' : 'Merken'}
            </button>

            {detail.type === 'movie' && (
              <button
                className="btn btn-secondary"
                title="MP4 direkt aufs Gerät sichern"
                onClick={() => setPickerTarget({ downloadOnly: true })}
              >
                <Download size={17} /> MP4 sichern
              </button>
            )}

            {detail.trailerKey && (
              <button className="btn btn-secondary" onClick={() => setTrailerOpen(true)}>
                <Film size={17} /> Trailer
              </button>
            )}
          </div>

          {/* Secondary Utility Bar (DE/EN per-title override, Reset Progress, Watched, Recommend, Remote) */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            {/* DE / EN / DE+EN Schnell-Umschalter pro Titel */}
            <div style={{ display: 'inline-flex', background: 'rgba(255,255,255,0.08)', borderRadius: 10, padding: 3, border: '1px solid var(--border)' }}>
              {(['de', 'en', 'both'] as SourceLanguageMode[]).map((m) => (
                <button
                  key={m}
                  onClick={() => setLangOverride(m === settings.sourceLanguage ? null : m)}
                  style={{
                    padding: '5px 10px',
                    borderRadius: 7,
                    fontSize: 12,
                    fontWeight: 700,
                    background: effectiveLang === m ? '#fff' : 'transparent',
                    color: effectiveLang === m ? '#0d0f14' : 'var(--text-muted)',
                  }}
                >
                  {m === 'de' ? 'DE' : m === 'en' ? 'EN' : 'DE+EN'}
                </button>
              ))}
            </div>

            {latestProgress && (
              <button className="btn btn-secondary btn-sm" onClick={() => void resetProgress(canonicalId)}>
                <RotateCcw size={14} /> Fortschritt zurücksetzen
              </button>
            )}

            {detail.type === 'movie' && (
              <button
                className="btn btn-secondary btn-sm"
                onClick={() =>
                  void markWatched({
                    contentId: canonicalId,
                    contentType: 'movie',
                    title: detail.title,
                    watched: !movieWatched,
                  })
                }
              >
                <Eye size={14} /> {movieWatched ? 'Als ungesehen' : 'Als gesehen'}
              </button>
            )}

            {activeProfile?.profile_index === 1 && (friendsState?.friends.length || 0) > 0 && (
              <>
                <button className="btn btn-secondary btn-sm" onClick={() => setRecommendOpen('recommend')}>
                  <Send size={14} /> Empfehlen
                </button>
                <button className="btn btn-secondary btn-sm" onClick={() => setRecommendOpen('shared')}>
                  <Users size={14} /> Gemeinsame Liste
                </button>
              </>
            )}

            {remoteDevices.map((dev) => (
              <button
                key={dev.device_id}
                className="btn btn-secondary btn-sm"
                onClick={() =>
                  sendRemoteCommand(dev.device_id, 'open', 0, {
                    type: detail.type,
                    id: canonicalId,
                    season: detail.type === 'series' ? latestProgress?.season || season : undefined,
                    episode: detail.type === 'series' ? latestProgress?.episode || 1 : undefined,
                    title: detail.title,
                    poster: detail.poster,
                  })
                }
              >
                <Smartphone size={14} /> Auf {dev.name} abspielen
              </button>
            ))}
          </div>
            </div>
          </div>
        </div>
      </section>

      <div className="page-wrap">
        {/* Seasons & Episodes */}
        {detail.type === 'series' && detail.seasons && detail.seasons.length > 0 && (
          <section style={{ marginBottom: 28 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
              <div className="chip-row">
                {detail.seasons.map((s) => (
                  <button
                    key={s.seasonNumber}
                    className={`chip ${season === s.seasonNumber ? 'active' : ''}`}
                    onClick={() => setSeason(s.seasonNumber)}
                  >
                    {s.name || `Staffel ${s.seasonNumber}`}
                  </button>
                ))}
              </div>
              <button className="btn btn-secondary btn-sm" onClick={handleShuffleEpisode} disabled={!episodes.length}>
                <Dices size={15} /> Zufällige Folge
              </button>
            </div>

            <div className="episode-list">
              {episodes.map((ep) => {
                const prog = progressForEpisode(ep.season, ep.episode);
                const pct = prog && prog.duration > 0 ? Math.round((prog.position / prog.duration) * 100) : 0;
                const watched = isWatched(canonicalId, ep.season, ep.episode);
                const fillerKind = fillerMap[ep.episode];

                return (
                  <div key={`${ep.season}-${ep.episode}`} className="episode-row">
                    <div
                      className="episode-thumb"
                      onClick={() =>
                        startPlayback(ep.season, ep.episode, ep.title, pct > 3 && pct < 92 && prog ? Math.floor(prog.position / 1000) : 0)
                      }
                    >
                      {ep.still || detail.backdrop ? (
                        <img src={ep.still || detail.backdrop} alt="" loading="lazy" />
                      ) : (
                        <div className="card-fallback">F{ep.episode}</div>
                      )}
                      {pct > 0 && (
                        <div className="card-progress-bar">
                          <div className="card-progress-fill" style={{ width: `${pct}%` }} />
                        </div>
                      )}
                    </div>

                    <div
                      className="episode-info"
                      onClick={() =>
                        startPlayback(ep.season, ep.episode, ep.title, pct > 3 && pct < 92 && prog ? Math.floor(prog.position / 1000) : 0)
                      }
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap', marginBottom: 3 }}>
                        <span style={{ fontWeight: 700, fontSize: 15 }}>
                          {ep.episode}. {ep.title}
                        </span>
                        {watched && <span className="tag ok">✓ Gesehen</span>}
                        {fillerKind === 'filler' && <span className="tag filler">FILLER</span>}
                        {fillerKind === 'recap' && <span className="tag recap">RÜCKBLICK</span>}
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-dim)', marginBottom: 4 }}>
                        {[ep.airDate, ep.runtime ? `${ep.runtime} Min.` : null].filter(Boolean).join(' · ')}
                      </div>
                      {ep.overview && (
                        <div
                          style={{
                            fontSize: 13,
                            color: 'var(--text-muted)',
                            lineHeight: 1.4,
                            display: '-webkit-box',
                            WebkitLineClamp: 2,
                            WebkitBoxOrient: 'vertical',
                            overflow: 'hidden',
                          }}
                        >
                          {ep.overview}
                        </div>
                      )}
                    </div>

                    <div className="episode-actions">
                      <button
                        className="btn btn-secondary btn-sm"
                        title="Quellen wählen"
                        onClick={() => setPickerTarget({ season: ep.season, episode: ep.episode, episodeTitle: ep.title })}
                      >
                        <ListVideo size={15} /> <span className="hide-xs">Quellen</span>
                      </button>
                      <button
                        className="icon-btn"
                        title="MP4 herunterladen"
                        onClick={() =>
                          setPickerTarget({ season: ep.season, episode: ep.episode, episodeTitle: ep.title, downloadOnly: true })
                        }
                      >
                        <Download size={16} />
                      </button>
                      <button
                        className="icon-btn"
                        title={watched ? 'Als ungesehen markieren' : 'Als gesehen markieren'}
                        onClick={() =>
                          void markWatched({
                            contentId: canonicalId,
                            contentType: 'series',
                            title: detail.title,
                            season: ep.season,
                            episode: ep.episode,
                            watched: !watched,
                          })
                        }
                      >
                        <Check size={16} color={watched ? 'var(--ok)' : undefined} />
                      </button>
                      {prog && (
                        <button
                          className="icon-btn"
                          title="Fortschritt dieser Folge zurücksetzen"
                          onClick={() => void resetProgress(canonicalId, ep.season, ep.episode)}
                        >
                          <RotateCcw size={15} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Cast */}
        {detail.cast && detail.cast.length > 0 && (
          <section style={{ marginBottom: 24 }}>
            <h2 className="row-title" style={{ marginBottom: 12 }}>Besetzung</h2>
            <div className="row-track">
              {detail.cast.map((c) => (
                <div key={c.id} style={{ flex: '0 0 112px', textAlign: 'center' }}>
                  <div
                    style={{
                      width: 84,
                      height: 84,
                      borderRadius: '50%',
                      overflow: 'hidden',
                      margin: '0 auto 8px',
                      background: 'var(--bg-card)',
                      border: '1px solid var(--border)',
                    }}
                  >
                    {c.profile ? (
                      <img src={c.profile} alt={c.name} loading="lazy" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    ) : (
                      <div className="card-fallback">{c.name.slice(0, 2)}</div>
                    )}
                  </div>
                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>{c.name}</div>
                  {c.character && <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{c.character}</div>}
                </div>
              ))}
            </div>
          </section>
        )}
      </div>

      {/* Stream Picker / MP4 Download Modal */}
      {pickerTarget && (
        <StreamPickerModal
          media={detail}
          season={pickerTarget.season}
          episode={pickerTarget.episode}
          episodeTitle={pickerTarget.episodeTitle}
          languageMode={effectiveLang}
          downloadMode={Boolean(pickerTarget.downloadOnly)}
          onSelect={(stream) => {
            const target = pickerTarget;
            setPickerTarget(null);
            startPlayback(target.season, target.episode, target.episodeTitle, 0, stream);
          }}
          onClose={() => setPickerTarget(null)}
        />
      )}

      {/* Trailer Modal */}
      {trailerOpen && detail.trailerKey && (
        <div className="modal-backdrop" onClick={() => setTrailerOpen(false)}>
          <div className="modal-box" style={{ maxWidth: 820, padding: 12 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
              <strong>Trailer – {detail.title}</strong>
              <button className="icon-btn" onClick={() => setTrailerOpen(false)}><X size={18} /></button>
            </div>
            <div style={{ position: 'relative', paddingTop: '56.25%', borderRadius: 12, overflow: 'hidden' }}>
              <iframe
                src={`https://www.youtube-nocookie.com/embed/${detail.trailerKey}?autoplay=1`}
                title="Trailer"
                allow="autoplay; encrypted-media; fullscreen"
                allowFullScreen
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', border: 0 }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Recommend / Shared Watchlist Modal */}
      {recommendOpen && (
        <div className="modal-backdrop" onClick={() => setRecommendOpen(null)}>
          <div className="modal-box" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h3 style={{ margin: 0 }}>
                {recommendOpen === 'recommend' ? 'Freunden empfehlen' : 'Auf gemeinsame Merkliste'}
              </h3>
              <button className="icon-btn" onClick={() => setRecommendOpen(null)}><X size={18} /></button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
              {(friendsState?.friends || []).map((f) => {
                const picked = selectedFriends.includes(f.user_id);
                return (
                  <button
                    key={f.user_id}
                    className="surface"
                    onClick={() =>
                      setSelectedFriends((prev) =>
                        picked ? prev.filter((id) => id !== f.user_id) : [...prev, f.user_id],
                      )
                    }
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '10px 12px',
                      borderColor: picked ? 'var(--accent)' : undefined,
                    }}
                  >
                    <span style={{ fontWeight: 600 }}>{f.name}</span>
                    {picked && <Check size={16} color="var(--accent)" />}
                  </button>
                );
              })}
            </div>
            {recommendOpen === 'recommend' && (
              <input
                className="input"
                placeholder="Kurze Notiz (optional)…"
                value={recommendNote}
                onChange={(e) => setRecommendNote(e.target.value)}
                style={{ marginBottom: 12 }}
              />
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn btn-secondary" onClick={() => setRecommendOpen(null)}>Abbrechen</button>
              <button className="btn btn-primary" disabled={!selectedFriends.length} onClick={() => void submitRecommend()}>
                Senden
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
