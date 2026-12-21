import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  Airplay,
  ArrowLeft,
  Captions,
  Download,
  FastForward,
  Flag,
  ListVideo,
  Maximize,
  Minimize,
  Moon,
  Pause,
  PictureInPicture2,
  Play,
  Rewind,
  Settings2,
  SkipForward,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useApp } from '../state/AppContext';
import { api } from '../core/api';
import { resolveToTmdbId } from '../core/tmdb';
import { runPluginsForMedia } from '../core/pluginRunner';
import { fetchAddonStreams, fetchOpenSubtitles } from '../core/addons';
import { fetchSkipIntervals, skipLabelFor } from '../core/skipIntro';
import {
  buildPartySource,
  findNextSplitPart,
  matchPartySource,
  rankStreams,
  recordSourceFailure,
  recordSourcePlay,
} from '../core/smartStreams';
import { activeCueText, parseSubtitles, SubtitleCue } from '../core/subtitles';
import { canControlParty, computeSyncCorrection, expectedPositionMs, isPartyHost, partyMediaKey } from '../core/partySync';
import { PartyMedia, PlaybackRequest, SkipInterval, StreamCandidate, SubtitleTrack } from '../core/types';
import { FriendsPartyPanel } from './FriendsPartyPanel';

interface PlayerOverlayProps {
  request: PlaybackRequest;
  onClose: () => void;
  onSwitchRequest: (next: PlaybackRequest) => void;
}

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function fmtEndsAt(remainingSec: number, rate: number): string {
  if (!Number.isFinite(remainingSec) || remainingSec <= 10) return '';
  const ms = Date.now() + (remainingSec / Math.max(0.25, rate)) * 1000;
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export const PlayerOverlay: React.FC<PlayerOverlayProps> = ({ request, onClose, onSwitchRequest }) => {
  const {
    activeProfile,
    plugins,
    addons,
    animeSkipClientId,
    settings,
    updateSettings,
    deviceLabel,
    syncProgress,
    party,
    partyPlayback,
    partySharedStream,
    partyClockOffsetMs,
    partySendPlayback,
    partyReportStatus,
    partyMoveMedia,
    partyShareStream,
    reportActivity,
    notify,
  } = useApp();

  const profileId = activeProfile?.profile_index || 1;
  const effectiveLang = request.languageOverride || settings.sourceLanguage;

  const rootRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const audioCtxRef = useRef<{ ctx: AudioContext; gain: GainNode; comp: DynamicsCompressorNode } | null>(null);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);

  const [allStreams, setAllStreams] = useState<StreamCandidate[]>(
    request.preselectedStream ? [request.preselectedStream] : [],
  );
  const [activeStream, setActiveStream] = useState<StreamCandidate | null>(request.preselectedStream || null);
  const [searching, setSearching] = useState(!request.preselectedStream);
  const [searchInfo, setSearchInfo] = useState('Suche beste Quelle…');
  const [playError, setPlayError] = useState('');
  const [buffering, setBuffering] = useState(true);

  const [paused, setPaused] = useState(false);
  const [currentTime, setCurrentTime] = useState(request.startPositionSec || 0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [airPlayAvailable, setAirPlayAvailable] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [doubleTapHint, setDoubleTapHint] = useState<string | null>(null);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);

  // Chrome hls.js Quality & Audio Tracks
  const [hlsLevels, setHlsLevels] = useState<Array<{ index: number; label: string }>>([]);
  const [hlsLevelIdx, setHlsLevelIdx] = useState<number>(-1); // -1 = Auto
  const [hlsAudioTracks, setHlsAudioTracks] = useState<Array<{ index: number; name: string }>>([]);
  const [hlsAudioIdx, setHlsAudioIdx] = useState<number>(0);

  // Panels inside player
  const [sidePanel, setSidePanel] = useState<null | 'sources' | 'subtitles' | 'extras' | 'social'>(null);
  const [socialStartTab, setSocialStartTab] = useState<'friends' | 'party'>('friends');

  // Skip intro / outro
  const [skipIntervals, setSkipIntervals] = useState<SkipInterval[]>([]);
  const [dismissedSkip, setDismissedSkip] = useState<string | null>(null);
  const [skipAppearAt, setSkipAppearAt] = useState<number>(0);

  // Dual Subtitles
  const [subTracks, setSubTracks] = useState<SubtitleTrack[]>([]);
  const [primarySubId, setPrimarySubId] = useState<string>('');
  const [secondarySubId, setSecondarySubId] = useState<string>('');
  const [primaryCues, setPrimaryCues] = useState<SubtitleCue[]>([]);
  const [secondaryCues, setSecondaryCues] = useState<SubtitleCue[]>([]);
  const [subOffsetSec, setSubOffsetSec] = useState(0);

  // Sleep Timer
  const [sleepTimer, setSleepTimer] = useState<{ mode: 'off' | 'end' | 'minutes'; endsAtMs?: number }>({ mode: 'off' });

  // Refs for timers / fallback / learning
  const triedUrlsRef = useRef<Set<string>>(new Set());
  const fallbackCountRef = useRef(0);
  const learnedRef = useRef(false);
  const startSeekAppliedRef = useRef(false);
  const suppressPartyBroadcastRef = useRef(false);
  const nudgingRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);
  const singleTapTimerRef = useRef<number | null>(null);
  const lastTapRef = useRef<{ at: number; side: 'left' | 'right' } | null>(null);
  const controlsVisibleRef = useRef(controlsVisible);
  controlsVisibleRef.current = controlsVisible;
  const activeStreamRef = useRef<StreamCandidate | null>(null);
  activeStreamRef.current = activeStream;
  const allStreamsRef = useRef<StreamCandidate[]>([]);
  allStreamsRef.current = allStreams;

  const mediaKey = useMemo(
    () => partyMediaKey(request.media.type, request.media.id, request.season, request.episode),
    [request.media.type, request.media.id, request.season, request.episode],
  );

  const partyMediaObj = useMemo<PartyMedia>(
    () => ({
      type: request.media.type,
      meta_id: request.media.id,
      meta_type: request.media.type,
      video_id:
        request.media.type === 'series' && request.season != null && request.episode != null
          ? `${request.media.id}:${request.season}:${request.episode}`
          : request.media.id,
      season: request.season ?? null,
      episode: request.episode ?? null,
      title: request.media.title,
      episode_title: request.episodeTitle ?? null,
      poster: request.media.poster ?? null,
      background: request.media.backdrop ?? null,
      logo: request.media.logo ?? null,
      source: activeStream ? buildPartySource(activeStream) : null,
    }),
    [request, activeStream],
  );

  const nextEpisode = useMemo(() => {
    if (request.media.type !== 'series' || !request.episodes?.length || request.episode == null) return null;
    const idx = request.episodes.findIndex((e) => e.season === request.season && e.episode === request.episode);
    if (idx >= 0 && idx + 1 < request.episodes.length) return request.episodes[idx + 1];
    return null;
  }, [request]);

  // Keep screen awake & lock page scroll during playback (prevents iOS/iPadOS scroll-edge blur over video)
  useEffect(() => {
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverflow = document.body.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';

    const wl = (navigator as unknown as { wakeLock?: { request: (t: string) => Promise<{ release: () => Promise<void> }> } }).wakeLock;
    if (wl) {
      wl.request('screen')
        .then((lock) => {
          wakeLockRef.current = lock;
        })
        .catch(() => {});
    }
    return () => {
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
      void wakeLockRef.current?.release().catch(() => {});
      wakeLockRef.current = null;
    };
  }, []);

  // Auto-hide controls (4.5s for comfortable iPhone/iPad touch interaction)
  const pokeControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      if (!videoRef.current?.paused && !sidePanel) {
        setControlsVisible(false);
      }
    }, 4500);
  }, [sidePanel]);

  useEffect(() => {
    pokeControls();
    return () => {
      if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
      if (singleTapTimerRef.current) window.clearTimeout(singleTapTimerRef.current);
    };
  }, [pokeControls]);

  // Reset per-episode state on request change
  useEffect(() => {
    triedUrlsRef.current.clear();
    fallbackCountRef.current = 0;
    learnedRef.current = false;
    startSeekAppliedRef.current = false;
    setPlayError('');
    setDismissedSkip(null);
    setAllStreams(request.preselectedStream ? [request.preselectedStream] : []);
    setActiveStream(request.preselectedStream || null);
    setSearching(!request.preselectedStream);
  }, [request]);

  // 1. Discover streams (German Providers + Stremio Addons) & smart-pick!
  useEffect(() => {
    const ctrl = new AbortController();
    let alive = true;
    const startedAt = Date.now();
    let picked = Boolean(request.preselectedStream);

    const pickIfReady = (pool: StreamCandidate[], stillLoading: boolean) => {
      if (picked || !alive) return;
      const ranked = rankStreams(pool, {
        profileId,
        seriesKey: request.media.type === 'series' ? request.media.id : undefined,
        langMode: effectiveLang,
      });

      // Guest in Watch Party: prefer host's source (PartySourceMatch.kt) or host's shared stream!
      if (party && !isPartyHost(party)) {
        const hostHit = matchPartySource(party.media.source, ranked);
        if (hostHit) {
          picked = true;
          setActiveStream(hostHit);
          setSearching(false);
          return;
        }
        const elapsed = Date.now() - startedAt;
        if (stillLoading && party.media.source && elapsed < 10_000) return;
        if (partySharedStream && partySharedStream.media_key === mediaKey) {
          picked = true;
          setActiveStream({
            id: 'party-shared',
            name: partySharedStream.name || 'Stream des Gastgebers',
            url: partySharedStream.url,
            headers: partySharedStream.headers,
            provider: partySharedStream.addon_name || 'Gastgeber',
            providerId: partySharedStream.addon_id || 'party',
            quality: 'Auto',
            format: /\.m3u8/i.test(partySharedStream.url) ? 'HLS' : 'MP4',
            language: 'unknown',
          });
          setSearching(false);
          return;
        }
      }

      if (!ranked.length) {
        if (!stillLoading) {
          setSearching(false);
          setPlayError('Keine abspielbare Quelle gefunden. Öffne „Quellen“ oder wechsle die Sprache.');
        }
        return;
      }

      const elapsed = Date.now() - startedAt;
      const best = ranked[0];
      const shouldStart =
        !stillLoading ||
        (best.format === 'MP4' && elapsed >= 2500) ||
        elapsed >= 7000;

      if (shouldStart) {
        picked = true;
        setActiveStream(best);
        setSearching(false);
      }
    };

    const tick = window.setInterval(() => {
      if (!picked && alive) pickIfReady(allStreamsRef.current, true);
    }, 500);

    (async () => {
      try {
        const resolved = request.media.tmdbId
          ? { tmdbId: request.media.tmdbId, type: request.media.type }
          : await resolveToTmdbId(request.media.id, request.media.type);
        const videoId =
          request.media.type === 'series' && request.season != null && request.episode != null
            ? `${request.media.imdbId || request.media.id}:${request.season}:${request.episode}`
            : request.media.imdbId || request.media.id;

        const collected: StreamCandidate[] = request.preselectedStream ? [request.preselectedStream] : [];
        const merge = (incoming: StreamCandidate[]) => {
          if (!alive || !incoming.length) return;
          const seen = new Set(collected.map((x) => x.url));
          for (const s of incoming) {
            if (!seen.has(s.url)) {
              seen.add(s.url);
              collected.push(s);
            }
          }
          setAllStreams([...collected]);
          pickIfReady(collected, true);
        };

        const jobs: Promise<void>[] = [];
        if (resolved?.tmdbId) {
          jobs.push(
            runPluginsForMedia({
              repos: plugins,
              profileId,
              tmdbId: resolved.tmdbId,
              mediaType: request.media.type === 'movie' ? 'movie' : 'tv',
              season: request.season,
              episode: request.episode,
              seriesKey: request.media.type === 'series' ? request.media.id : undefined,
              langMode: effectiveLang,
              signal: ctrl.signal,
              onProgress: ({ provider, streams, done, total }) => {
                if (!alive) return;
                setSearchInfo(`Durchsuche ${provider.name} (${done}/${total})…`);
                merge(streams);
              },
            }).then(() => {}),
          );
        }

        jobs.push(fetchAddonStreams(addons, request.media.type, videoId).then(merge));
        await Promise.all(jobs);
        if (alive) {
          setSearching(false);
          pickIfReady(collected, false);
        }
      } catch {
        if (alive) setSearching(false);
      }
    })();

    return () => {
      alive = false;
      ctrl.abort();
      window.clearInterval(tick);
    };
  }, [addons, effectiveLang, mediaKey, party, partySharedStream, plugins, profileId, request]);

  // 2. Fetch Skip Intro/Outro segments & OpenSubtitles in parallel
  useEffect(() => {
    let alive = true;
    const videoId =
      request.media.type === 'series' && request.season != null && request.episode != null
        ? `${request.media.imdbId || request.media.id}:${request.season}:${request.episode}`
        : request.media.imdbId || request.media.id;

    if (settings.skipIntroButton) {
      void fetchSkipIntervals({
        imdbId: request.media.imdbId || (request.media.id.startsWith('tt') ? request.media.id : undefined),
        tmdbId: request.media.tmdbId,
        type: request.media.type,
        season: request.season,
        episode: request.episode,
        animeSkipClientId,
      }).then((list) => {
        if (alive) setSkipIntervals(list);
      });
    }

    void fetchOpenSubtitles(addons, request.media.type, videoId).then((tracks) => {
      if (!alive) return;
      setSubTracks(tracks);
      if (settings.autoSubtitles && effectiveLang === 'en' && tracks.length) {
        const de = tracks.find((t) => t.lang.startsWith('de') || t.lang === 'ger' || t.lang === 'deu');
        const en = tracks.find((t) => t.lang.startsWith('en') || t.lang === 'eng');
        const chosen = de || en;
        if (chosen) setPrimarySubId(chosen.id);
      }
    });

    return () => {
      alive = false;
    };
  }, [addons, animeSkipClientId, effectiveLang, request, settings.autoSubtitles, settings.skipIntroButton]);

  // Load selected subtitle files (primary & secondary)
  const loadSubtitleTrack = useCallback(async (trackId: string, setCues: (c: SubtitleCue[]) => void) => {
    if (!trackId) {
      setCues([]);
      return;
    }
    const track = subTracks.find((t) => t.id === trackId);
    if (!track) {
      setCues([]);
      return;
    }
    try {
      const res = await api.proxyFetch({ url: track.url, method: 'GET', timeout: 10 });
      if (res.ok && res.text) {
        setCues(parseSubtitles(res.text));
      }
    } catch {
      setCues([]);
    }
  }, [subTracks]);

  useEffect(() => {
    void loadSubtitleTrack(primarySubId, setPrimaryCues);
  }, [primarySubId, loadSubtitleTrack]);

  useEffect(() => {
    void loadSubtitleTrack(secondarySubId, setSecondaryCues);
  }, [secondarySubId, loadSubtitleTrack]);

  // Silent fallback helper (PC 0.2.25: up to 3 automatic retries if stream errors or stalls > 10s)
  const tryNextFallback = useCallback(
    (reason: string) => {
      const cur = activeStreamRef.current;
      if (cur) {
        triedUrlsRef.current.add(cur.url);
        recordSourceFailure(profileId, cur);
      }
      if (!settings.silentFallback || fallbackCountRef.current >= 3) {
        setPlayError(`Wiedergabe fehlgeschlagen (${reason}). Bitte wähle eine andere Quelle.`);
        setBuffering(false);
        return;
      }
      const ranked = rankStreams(allStreamsRef.current, {
        profileId,
        seriesKey: request.media.type === 'series' ? request.media.id : undefined,
        langMode: effectiveLang,
      });
      const next = ranked.find((s) => !triedUrlsRef.current.has(s.url));
      if (!next) {
        setPlayError(`Quelle hängt (${reason}). Keine weitere Quelle verfügbar.`);
        setBuffering(false);
        return;
      }
      fallbackCountRef.current += 1;
      notify(`Wechsle automatisch zur nächsten Quelle (${next.provider})…`);
      setActiveStream(next);
    },
    [effectiveLang, notify, profileId, request.media.id, request.media.type, settings.silentFallback],
  );

  // 3. Attach activeStream to <video> via Safari-safe opaque proxy ticket!
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !activeStream) return;
    let cancelled = false;
    setPlayError('');
    setBuffering(true);
    setAutoplayBlocked(false);
    setHlsLevels([]);
    setHlsLevelIdx(-1);
    setHlsAudioTracks([]);
    setHlsAudioIdx(0);
    learnedRef.current = false;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    partyReportStatus('loading', mediaKey);

    // Host optionally shares stream with Watch Party
    if (party && isPartyHost(party)) {
      if (settings.sharePartyStream) {
        partyShareStream({
          media_key: mediaKey,
          url: activeStream.url,
          headers: activeStream.headers,
          name: activeStream.name,
          addon_name: activeStream.provider,
          addon_id: activeStream.providerId,
          stream_type: activeStream.format.toLowerCase(),
        });
      }
    }

    // Stall watchdog (12s without starting -> silent fallback)
    let startedPlaying = false;
    const stallTimer = window.setTimeout(() => {
      if (!cancelled && !startedPlaying && video.readyState < 2) {
        tryNextFallback('Zeitüberschreitung');
      }
    }, 12_000);

    const onPlayingStart = () => {
      startedPlaying = true;
      window.clearTimeout(stallTimer);
      setBuffering(false);
      partyReportStatus('ready', mediaKey);
    };
    video.addEventListener('playing', onPlayingStart);

    (async () => {
      try {
        const suffix =
          request.season != null && request.episode != null
            ? ` S${String(request.season).padStart(2, '0')}E${String(request.episode).padStart(2, '0')}`
            : '';
        const ticket = await api.createStreamTicket(
          activeStream.url,
          activeStream.headers,
          `${request.media.title}${suffix}.mp4`,
        );
        if (cancelled) return;

        const isHls = activeStream.format === 'HLS' || /\.m3u8/i.test(activeStream.url);
        const safariNativeHls = video.canPlayType('application/vnd.apple.mpegurl') !== '';

        const safePlay = () => {
          void video.play().catch((err) => {
            if (!cancelled && err && (err.name === 'NotAllowedError' || /user didn't interact/i.test(String(err.message || '')))) {
              setAutoplayBlocked(true);
              setBuffering(false);
            }
          });
        };

        if (isHls && safariNativeHls) {
          // Safari iOS/iPadOS/macOS native HLS (supports VOE split audio, AirPlay & PiP!)
          video.src = ticket.hlsUrl;
          video.load();
          safePlay();
        } else if (isHls && Hls.isSupported()) {
          let mediaRecoveries = 0;
          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            startFragPrefetch: true,
            maxBufferLength: 35,
            backBufferLength: 30,
            maxBufferHole: 0.5,
            fragLoadingMaxRetry: 4,
            manifestLoadingMaxRetry: 3,
          });
          hlsRef.current = hls;
          hls.loadSource(ticket.hlsUrl);
          hls.attachMedia(video);
          hls.on(Hls.Events.MANIFEST_PARSED, (_e, data) => {
            if (cancelled) return;
            const lvls = (data.levels || []).map((l, idx) => ({
              index: idx,
              label: l.height ? `${l.height}p` : `${Math.round((l.bitrate || 0) / 1000)} kbps`,
            }));
            if (lvls.length > 1) setHlsLevels(lvls);
            if (hls.audioTracks && hls.audioTracks.length > 1) {
              setHlsAudioTracks(hls.audioTracks.map((t, idx) => ({ index: idx, name: t.name || t.lang || `Ton ${idx + 1}` })));
              setHlsAudioIdx(hls.audioTrack);
            }
            safePlay();
          });
          hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
            if (cancelled || !hls.audioTracks || hls.audioTracks.length <= 1) return;
            setHlsAudioTracks(hls.audioTracks.map((t, idx) => ({ index: idx, name: t.name || t.lang || `Ton ${idx + 1}` })));
            setHlsAudioIdx(hls.audioTrack);
          });
          hls.on(Hls.Events.ERROR, (_ev, data) => {
            if (cancelled) return;
            if (data.fatal) {
              if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
                hls.startLoad();
              } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 2) {
                mediaRecoveries++;
                hls.recoverMediaError();
              } else {
                hls.destroy();
                tryNextFallback('HLS-Fehler');
              }
            }
          });
        } else {
          video.src = ticket.directUrl;
          video.load();
          safePlay();
        }
      } catch (err) {
        if (!cancelled) tryNextFallback(err instanceof Error ? err.message : 'Stream-Fehler');
      }
    })();

    return () => {
      cancelled = true;
      window.clearTimeout(stallTimer);
      video.removeEventListener('playing', onPlayingStart);
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      video.removeAttribute('src');
      video.load();
    };
  }, [activeStream, mediaKey, party, partyReportStatus, partyShareStream, request.episode, request.media.title, request.season, settings.sharePartyStream, tryNextFallback]);

  // Apply Night Mode (DynamicsCompressor) & Volume Boost (up to 200%) via Web Audio API when enabled
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const needsWebAudio = settings.nightMode || settings.volumeBoost > 1.02;
    if (!needsWebAudio && !audioCtxRef.current) return;

    try {
      if (!audioCtxRef.current) {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const src = ctx.createMediaElementSource(video);
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -24;
        comp.knee.value = 30;
        comp.ratio.value = 12;
        comp.attack.value = 0.003;
        comp.release.value = 0.25;
        const gain = ctx.createGain();
        src.connect(comp);
        comp.connect(gain);
        gain.connect(ctx.destination);
        audioCtxRef.current = { ctx, gain, comp };
      }
      const { ctx, gain, comp } = audioCtxRef.current;
      if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
      comp.ratio.value = settings.nightMode ? 12 : 1;
      gain.gain.value = Math.min(2, Math.max(0.5, settings.volumeBoost));
    } catch {
      // Safari sometimes blocks Web Audio on cross-origin/AirPlay; degrade silently
    }
  }, [settings.nightMode, settings.volumeBoost]);

  // Detect Safari AirPlay support
  useEffect(() => {
    const video = videoRef.current as (HTMLVideoElement & { webkitShowPlaybackTargetPicker?: () => void }) | null;
    if (!video || !('WebKitPlaybackTargetAvailabilityEvent' in window)) return;
    const handler = (ev: Event) => {
      const avail = (ev as unknown as { availability?: string }).availability === 'available';
      setAirPlayAvailable(avail);
    };
    video.addEventListener('webkitplaybacktargetavailabilitychanged', handler);
    return () => video.removeEventListener('webkitplaybacktargetavailabilitychanged', handler);
  }, []);

  // Sync Fullscreen state when user presses ESC in Chrome/Safari Desktop
  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // Media Session API (Chrome Windows Media Overlay, Android, iOS Lock Screen & Mac media keys!)
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const sub =
      request.season != null && request.episode != null
        ? `Staffel ${request.season} · Folge ${request.episode}${request.episodeTitle ? ` – ${request.episodeTitle}` : ''}`
        : request.media.year || 'WatchParty';
    navigator.mediaSession.metadata = new MediaMetadata({
      title: request.media.title,
      artist: sub,
      album: 'WatchParty',
      artwork: request.media.poster ? [{ src: request.media.poster, sizes: '512x512', type: 'image/jpeg' }] : [],
    });
    navigator.mediaSession.setActionHandler('play', () => void videoRef.current?.play());
    navigator.mediaSession.setActionHandler('pause', () => videoRef.current?.pause());
    navigator.mediaSession.setActionHandler('seekbackward', () => {
      if (videoRef.current) seekTo(Math.max(0, videoRef.current.currentTime - 10));
    });
    navigator.mediaSession.setActionHandler('seekforward', () => {
      if (videoRef.current) seekTo(Math.min(videoRef.current.duration || 0, videoRef.current.currentTime + 10));
    });
    try {
      navigator.mediaSession.setActionHandler('seekto', (details) => {
        if (typeof details.seekTime === 'number') seekTo(details.seekTime);
      });
    } catch {
      // older Safari versions
    }
    return () => {
      navigator.mediaSession.metadata = null;
    };
  }, [request]);

  // Apply incoming Watch Party playback state (exact sync with nudge ±5% / seek > 1.5s)
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !party || !partyPlayback) return;
    if (partyPlayback.media_key && partyPlayback.media_key !== mediaKey) return;
    if (partyPlayback.member_id === party.member_id) return;

    const applySync = () => {
      if (!video || video.readyState < 1) return;
      const nowServerMs = Date.now() + partyClockOffsetMs;
      const expected = expectedPositionMs(partyPlayback, nowServerMs, (video.duration || 0) * 1000);
      const localMs = video.currentTime * 1000;
      const corr = computeSyncCorrection(localMs, expected, partyPlayback, nudgingRef.current);

      suppressPartyBroadcastRef.current = true;
      try {
        if (partyPlayback.paused && !video.paused) {
          video.pause();
        } else if (!partyPlayback.paused && video.paused) {
          void video.play().catch(() => {});
        }
        if (corr.kind === 'seek') {
          nudgingRef.current = false;
          video.playbackRate = partyPlayback.rate || 1;
          video.currentTime = corr.positionMs / 1000;
        } else if (corr.kind === 'nudge') {
          nudgingRef.current = true;
          video.playbackRate = corr.rate;
        } else {
          nudgingRef.current = false;
          video.playbackRate = partyPlayback.rate || 1;
        }
      } finally {
        window.setTimeout(() => {
          suppressPartyBroadcastRef.current = false;
        }, 250);
      }
    };

    applySync();
    const interval = window.setInterval(applySync, 2000);
    return () => window.clearInterval(interval);
  }, [mediaKey, party, partyClockOffsetMs, partyPlayback]);

  // Periodic watch progress + Friends activity sync + Sleep timer check + 20s smart learning
  useEffect(() => {
    const pushNow = () => {
      const v = videoRef.current;
      if (!v || !Number.isFinite(v.duration) || v.duration < 30) return;
      void syncProgress({
        contentId: request.media.id,
        contentType: request.media.type,
        videoId:
          request.media.type === 'series' && request.season != null && request.episode != null
            ? `${request.media.id}:${request.season}:${request.episode}`
            : request.media.id,
        season: request.season,
        episode: request.episode,
        positionMs: v.currentTime * 1000,
        durationMs: v.duration * 1000,
      });
      reportActivity(partyMediaObj, Math.round(v.currentTime * 1000), Math.round(v.duration * 1000), v.paused);
    };

    const timer = window.setInterval(() => {
      const v = videoRef.current;
      if (!v) return;
      if (!v.paused && v.currentTime >= 20 && !learnedRef.current && activeStreamRef.current) {
        learnedRef.current = true;
        const st = activeStreamRef.current;
        recordSourcePlay(profileId, st, request.media.type === 'series' ? request.media.id : undefined);
        void api
          .pushSourceHistory(profileId, [
            {
              content_id: request.media.id,
              season: request.season ?? null,
              episode: request.episode ?? null,
              provider: st.provider,
              stream_name: st.name,
              quality: st.quality,
              language: st.language,
              device: deviceLabel,
              platform: 'web',
              watched_ms: Date.now(),
            },
          ])
          .catch(() => {});
      }
      if (sleepTimer.mode === 'minutes' && sleepTimer.endsAtMs && Date.now() >= sleepTimer.endsAtMs) {
        v.pause();
        setSleepTimer({ mode: 'off' });
        notify('Schlaf-Timer abgelaufen – Wiedergabe pausiert');
      }
      pushNow();
    }, 15_000);

    return () => {
      window.clearInterval(timer);
      pushNow();
      reportActivity(null);
    };
  }, [deviceLabel, notify, partyMediaObj, profileId, reportActivity, request, sleepTimer, syncProgress]);

  // Playback control helpers
  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => {});
      if (party && canControlParty(party) && !suppressPartyBroadcastRef.current) {
        partySendPlayback({ paused: false, position_ms: Math.round(v.currentTime * 1000), rate: playbackRate, media_key: mediaKey });
      }
    } else {
      v.pause();
      if (party && canControlParty(party) && !suppressPartyBroadcastRef.current) {
        partySendPlayback({ paused: true, position_ms: Math.round(v.currentTime * 1000), rate: playbackRate, media_key: mediaKey });
      }
    }
    pokeControls();
  }, [mediaKey, party, partySendPlayback, playbackRate, pokeControls]);

  const seekTo = useCallback(
    (sec: number) => {
      const v = videoRef.current;
      if (!v) return;
      const clamped = Math.max(0, Math.min(v.duration || sec, sec));
      v.currentTime = clamped;
      setCurrentTime(clamped);
      if (party && canControlParty(party) && !suppressPartyBroadcastRef.current) {
        partySendPlayback({ paused: v.paused, position_ms: Math.round(clamped * 1000), rate: playbackRate, media_key: mediaKey });
      }
      pokeControls();
    },
    [mediaKey, party, partySendPlayback, playbackRate, pokeControls],
  );

  const changeRate = (rate: number) => {
    setPlaybackRate(rate);
    if (videoRef.current) videoRef.current.playbackRate = rate;
    if (party && canControlParty(party)) {
      partySendPlayback({
        paused: Boolean(videoRef.current?.paused),
        position_ms: Math.round((videoRef.current?.currentTime || 0) * 1000),
        rate,
        media_key: mediaKey,
      });
    }
  };

  const toggleFullscreen = () => {
    const el = rootRef.current;
    const v = videoRef.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    } else if (el?.requestFullscreen) {
      void el.requestFullscreen().then(() => setIsFullscreen(true)).catch(() => {
        // Fallback for iPhone Safari which only supports native video fullscreen
        v?.webkitEnterFullscreen?.();
      });
    } else if (v?.webkitEnterFullscreen) {
      v.webkitEnterFullscreen();
    }
  };

  const togglePiP = async () => {
    const v = videoRef.current as (HTMLVideoElement & {
      webkitPresentationMode?: string;
      webkitSetPresentationMode?: (m: string) => void;
    }) | null;
    if (!v) return;
    try {
      if (document.pictureInPictureElement) {
        await document.exitPictureInPicture();
      } else if (v.requestPictureInPicture) {
        await v.requestPictureInPicture();
      } else if (v.webkitSetPresentationMode) {
        v.webkitSetPresentationMode(
          v.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture',
        );
      }
    } catch {
      notify('Bild-in-Bild auf diesem Gerät gerade nicht verfügbar');
    }
  };

  const showAirPlay = () => {
    const v = videoRef.current as (HTMLVideoElement & { webkitShowPlaybackTargetPicker?: () => void }) | null;
    v?.webkitShowPlaybackTargetPicker?.();
  };

  const playNextEpisode = useCallback(() => {
    if (!nextEpisode) return;
    const nextMedia: PartyMedia = {
      ...partyMediaObj,
      season: nextEpisode.season,
      episode: nextEpisode.episode,
      episode_title: nextEpisode.title,
      video_id: `${request.media.id}:${nextEpisode.season}:${nextEpisode.episode}`,
    };
    if (party && isPartyHost(party)) {
      void partyMoveMedia(nextMedia, 0);
    }
    onSwitchRequest({
      ...request,
      season: nextEpisode.season,
      episode: nextEpisode.episode,
      episodeTitle: nextEpisode.title,
      startPositionSec: 0,
      preselectedStream: undefined,
    });
  }, [nextEpisode, onSwitchRequest, party, partyMediaObj, partyMoveMedia, request]);

  // Handle video ended: Sleep Timer "end of episode", Teil 2/2 split episode, or Next Episode!
  const handleEnded = () => {
    if (sleepTimer.mode === 'end') {
      setSleepTimer({ mode: 'off' });
      notify('Schlaf-Timer: Am Ende der Folge gestoppt');
      return;
    }
    if (activeStream) {
      const part2 = findNextSplitPart(activeStream, allStreams);
      if (part2) {
        notify(`Starte Teil ${part2.partNumber}/${part2.partTotal}…`);
        setActiveStream(part2);
        return;
      }
    }
    if (nextEpisode && (!party || isPartyHost(party))) {
      notify(`Nächste Folge: S${nextEpisode.season} F${nextEpisode.episode}`);
      playNextEpisode();
    }
  };

  // Active Skip segment + optional Auto-Skip
  const activeSkip = useMemo(() => {
    if (!settings.skipIntroButton) return null;
    return skipIntervals.find((seg) => currentTime >= seg.startSec && currentTime < seg.endSec - 1) || null;
  }, [currentTime, settings.skipIntroButton, skipIntervals]);

  const skipKey = activeSkip ? `${activeSkip.type}:${Math.round(activeSkip.startSec)}` : null;

  useEffect(() => {
    if (!activeSkip || !skipKey) return;
    setSkipAppearAt(Date.now());
    const shouldAuto =
      (activeSkip.type === 'intro' && settings.autoSkipIntro) ||
      (activeSkip.type === 'recap' && settings.autoSkipRecap) ||
      (activeSkip.type === 'outro' && settings.autoSkipOutro) ||
      (activeSkip.type === 'credits' && settings.autoSkipCredits);
    if (shouldAuto) {
      seekTo(activeSkip.endSec);
      notify(`${skipLabelFor(activeSkip.type)} (Auto)`);
    }
  }, [skipKey]);

  const [skipBarPct, setSkipBarPct] = useState(100);
  useEffect(() => {
    if (!activeSkip || !skipKey || dismissedSkip === skipKey) return;
    const t = window.setInterval(() => {
      const elapsed = Date.now() - skipAppearAt;
      const remain = Math.max(0, 10_000 - elapsed);
      setSkipBarPct((remain / 10_000) * 100);
      if (remain <= 0) setDismissedSkip(skipKey);
    }, 150);
    return () => window.clearInterval(t);
  }, [activeSkip, dismissedSkip, skipAppearAt, skipKey]);

  // Keyboard shortcuts (Desktop / iPad keyboard)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT' || (e.target as HTMLElement)?.tagName === 'TEXTAREA') return;
      if (e.code === 'Space' || e.key === 'k') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        seekTo((videoRef.current?.currentTime || 0) - 10);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        seekTo((videoRef.current?.currentTime || 0) + 10);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        if (videoRef.current) {
          const nv = Math.min(1, +(videoRef.current.volume + 0.1).toFixed(2));
          videoRef.current.volume = nv;
          videoRef.current.muted = false;
          setVolume(nv);
          setMuted(false);
        }
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        if (videoRef.current) {
          const nv = Math.max(0, +(videoRef.current.volume - 0.1).toFixed(2));
          videoRef.current.volume = nv;
          setVolume(nv);
          setMuted(nv === 0);
        }
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        if (videoRef.current) {
          videoRef.current.muted = !videoRef.current.muted;
          setMuted(videoRef.current.muted);
        }
      } else if ((e.key === 's' || e.key === 'S') && activeSkip) {
        e.preventDefault();
        seekTo(activeSkip.endSec);
      } else if (e.key === 'Escape') {
        if (sidePanel) setSidePanel(null);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeSkip, onClose, seekTo, sidePanel, togglePlay]);

  // Tap / Double-tap ±10s gesture on video surface (iOS Safari touch-safe: mousemove never fights click!)
  const handleVideoTap = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('.player-interactive')) {
      // Keep controls alive while tapping any button or seek bar
      pokeControls();
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const side: 'left' | 'right' = x < rect.width / 2 ? 'left' : 'right';
    const now = Date.now();

    if (lastTapRef.current && now - lastTapRef.current.at < 280 && lastTapRef.current.side === side) {
      if (singleTapTimerRef.current) {
        window.clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = null;
      }
      lastTapRef.current = null;
      const delta = side === 'left' ? -10 : 10;
      seekTo((videoRef.current?.currentTime || 0) + delta);
      setDoubleTapHint(delta > 0 ? '+10 s' : '-10 s');
      window.setTimeout(() => setDoubleTapHint(null), 650);
      return;
    }

    lastTapRef.current = { at: now, side };
    if (!controlsVisibleRef.current) {
      // Instant show on single tap when hidden — stays visible 4.5s!
      pokeControls();
    } else {
      // Delay hide slightly so a 2nd tap (±10s double-tap) can cancel hiding
      if (singleTapTimerRef.current) window.clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = window.setTimeout(() => {
        singleTapTimerRef.current = null;
        if (!videoRef.current?.paused && !sidePanel) {
          if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
          setControlsVisible(false);
        }
      }, 240);
    }
  };

  const downloadMp4 = async (s: StreamCandidate) => {
    try {
      const suffix =
        request.season != null && request.episode != null
          ? ` S${String(request.season).padStart(2, '0')}E${String(request.episode).padStart(2, '0')}`
          : '';
      const fn = `${request.media.title}${suffix}.mp4`;
      const ticket = await api.createStreamTicket(s.url, s.headers, fn);
      const a = document.createElement('a');
      a.href = ticket.downloadUrl;
      a.download = fn;
      document.body.appendChild(a);
      a.click();
      a.remove();
      notify(`MP4-Download gestartet: ${fn}`, 'ok');
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Download fehlgeschlagen', 'err');
    }
  };

  const primaryText = activeCueText(primaryCues, currentTime, subOffsetSec);
  const secondaryText = activeCueText(secondaryCues, currentTime, subOffsetSec);
  const endsAt = fmtEndsAt(duration - currentTime, playbackRate);
  const rankedStreams = useMemo(
    () =>
      rankStreams(allStreams, {
        profileId,
        seriesKey: request.media.type === 'series' ? request.media.id : undefined,
        langMode: effectiveLang,
      }),
    [allStreams, effectiveLang, profileId, request.media.id, request.media.type],
  );

  return (
    <div
      ref={rootRef}
      className={`player-root ${!controlsVisible && !paused && !sidePanel ? 'hide-cursor' : ''}`}
      onPointerMove={(e) => {
        // Only reveal on real desktop mouse movement — never on iOS touch synthetic events!
        if (e.pointerType === 'mouse') pokeControls();
      }}
      onClick={handleVideoTap}
    >
      <video
        ref={videoRef}
        className="player-video"
        playsInline
        x-webkit-airplay="allow"
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          setDuration(v.duration || 0);
          if (!startSeekAppliedRef.current && request.startPositionSec && request.startPositionSec > 5 && !party) {
            startSeekAppliedRef.current = true;
            v.currentTime = Math.min(request.startPositionSec, Math.max(0, (v.duration || 0) - 10));
          }
        }}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          setCurrentTime(v.currentTime || 0);
          if (v.buffered.length) {
            setBufferedEnd(v.buffered.end(v.buffered.length - 1));
          }
        }}
        onPlay={() => setPaused(false)}
        onPause={() => setPaused(true)}
        onWaiting={() => {
          setBuffering(true);
          partyReportStatus('buffering', mediaKey);
        }}
        onCanPlay={() => setBuffering(false)}
        onEnded={handleEnded}
        onError={() => {
          if (activeStreamRef.current) tryNextFallback('Video-Fehler');
        }}
      />

      {/* Double-tap visual indicator */}
      {doubleTapHint && (
        <div
          style={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            padding: '12px 22px',
            borderRadius: 999,
            background: 'rgba(0,0,0,0.75)',
            fontSize: 20,
            fontWeight: 800,
            pointerEvents: 'none',
          }}
        >
          {doubleTapHint}
        </div>
      )}

      {/* Chrome Autoplay Blocked Big Play Button */}
      {autoplayBlocked && !playError && (
        <button
          className="btn btn-primary player-interactive"
          onClick={(e) => {
            e.stopPropagation();
            setAutoplayBlocked(false);
            void videoRef.current?.play().catch(() => {});
          }}
          style={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            zIndex: 14,
            minHeight: 56,
            padding: '0 26px',
            borderRadius: 999,
            fontSize: 16,
          }}
        >
          <Play size={22} fill="#fff" /> Wiedergabe starten
        </button>
      )}

      {/* Loading / Error center indicator */}
      {(searching || buffering || playError) && (
        <div
          className="player-interactive"
          style={{
            position: 'absolute',
            top: '50%',
            left: '50%',
            transform: 'translate(-50%, -50%)',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: 12,
            padding: 20,
            borderRadius: 16,
            background: 'rgba(12, 14, 21, 0.86)',
            border: '1px solid var(--border-strong)',
            maxWidth: 'min(90vw, 420px)',
            textAlign: 'center',
          }}
        >
          {playError ? (
            <>
              <div style={{ color: '#ff8e99', fontWeight: 700 }}>{playError}</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                <button className="btn btn-primary btn-sm" onClick={() => setSidePanel('sources')}>
                  <ListVideo size={15} /> Andere Quelle wählen ({rankedStreams.length})
                </button>
                <button className="btn btn-secondary btn-sm" onClick={onClose}>
                  Schließen
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="spinner" />
              <div style={{ fontSize: 13.5, color: 'var(--text-muted)' }}>
                {searching ? searchInfo : activeStream ? `Lade ${activeStream.provider}…` : 'Puffere…'}
              </div>
            </>
          )}
        </div>
      )}

      {/* Dual Subtitles Overlay */}
      {(primaryText || secondaryText) && (
        <div className="subtitle-layer">
          {secondaryText && (
            <div className="subtitle-box secondary" style={{ fontSize: `${Math.round(16 * (settings.subtitleSize / 100))}px` }}>
              {secondaryText}
            </div>
          )}
          {primaryText && (
            <div className="subtitle-box" style={{ fontSize: `${Math.round(20 * (settings.subtitleSize / 100))}px` }}>
              {primaryText}
            </div>
          )}
        </div>
      )}

      {/* Compact Android TV Build 23 / PC 0.2.34 Skip Button */}
      {activeSkip && skipKey && dismissedSkip !== skipKey && (
        <button
          className="skip-btn player-interactive"
          onClick={(e) => {
            e.stopPropagation();
            seekTo(activeSkip.endSec);
            setDismissedSkip(skipKey);
          }}
        >
          <SkipForward size={16} />
          <span>{skipLabelFor(activeSkip.type)}</span>
          <div className="skip-btn-progress">
            <div style={{ width: `${skipBarPct}%` }} />
          </div>
        </button>
      )}

      {/* Controls Overlay */}
      <div className={`player-overlay ${controlsVisible || paused || sidePanel ? 'visible' : 'hidden'}`}>
        {/* Top Bar */}
        <div className="player-top player-interactive">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <button className="player-btn" onClick={onClose} title="Player schließen">
              <ArrowLeft size={19} />
            </button>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 15.5, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {request.media.title}
                {request.season != null && request.episode != null ? ` · S${request.season} F${request.episode}` : ''}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                {[request.episodeTitle, activeStream?.name].filter(Boolean).join(' · ')}
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
            {party && (
              <button
                className="player-btn"
                style={{ background: 'rgba(229,9,20,0.75)' }}
                onClick={() => {
                  setSocialStartTab('party');
                  setSidePanel(sidePanel === 'social' ? null : 'social');
                }}
              >
                <span className="live-dot" />
                <span>{party.code} ({party.members.length})</span>
              </button>
            )}

            <button
              className="player-btn"
              title="Freunde & Watch Party"
              onClick={() => {
                setSocialStartTab(activeProfile?.profile_index === 1 ? 'friends' : 'party');
                setSidePanel(sidePanel === 'social' ? null : 'social');
              }}
            >
              <Users size={18} />
            </button>

            <button
              className="player-btn"
              title="Quellen wechseln"
              onClick={() => setSidePanel(sidePanel === 'sources' ? null : 'sources')}
            >
              <ListVideo size={18} />
              <span style={{ fontSize: 12 }}>{rankedStreams.length}</span>
            </button>

            <button
              className="player-btn"
              title="Untertitel (inkl. 2. Untertitel)"
              onClick={() => setSidePanel(sidePanel === 'subtitles' ? null : 'subtitles')}
            >
              <Captions size={18} color={primarySubId ? 'var(--accent)' : undefined} />
            </button>

            <button
              className="player-btn"
              title="Extras (Schlaf-Timer, Nachtmodus, Tempo)"
              onClick={() => setSidePanel(sidePanel === 'extras' ? null : 'extras')}
            >
              <Settings2 size={18} />
            </button>
          </div>
        </div>

        {/* Bottom Bar */}
        <div className="player-bottom player-interactive">
          {/* Seek Bar with Skip-Intro Markers */}
          <div className="seek-wrap">
            <div className="seek-track">
              <div className="seek-buffer" style={{ width: `${duration ? (bufferedEnd / duration) * 100 : 0}%` }} />
              {skipIntervals.map((seg, i) =>
                duration > 0 ? (
                  <div
                    key={i}
                    className="seek-marker"
                    style={{
                      left: `${(seg.startSec / duration) * 100}%`,
                      width: `${Math.max(0.6, ((seg.endSec - seg.startSec) / duration) * 100)}%`,
                    }}
                  />
                ) : null,
              )}
              <div className="seek-fill" style={{ width: `${duration ? (currentTime / duration) * 100 : 0}%` }} />
            </div>
            <input
              type="range"
              className="seek-range"
              min={0}
              max={duration || 100}
              step={0.5}
              value={currentTime}
              onChange={(e) => seekTo(Number(e.target.value))}
            />
          </div>

          <div className="player-controls-row">
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <button className="player-btn" onClick={togglePlay}>
                {paused ? <Play size={20} fill="#fff" /> : <Pause size={20} fill="#fff" />}
              </button>
              <button className="player-btn" onClick={() => seekTo(currentTime - 10)} title="10 s zurück">
                <Rewind size={18} />
              </button>
              <button className="player-btn" onClick={() => seekTo(currentTime + 10)} title="10 s vor">
                <FastForward size={18} />
              </button>

              <div className="desktop-volume">
                <button
                  className="player-btn"
                  onClick={() => {
                    if (!videoRef.current) return;
                    videoRef.current.muted = !videoRef.current.muted;
                    setMuted(videoRef.current.muted);
                  }}
                >
                  {muted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.05}
                  value={muted ? 0 : volume}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setVolume(v);
                    if (videoRef.current) {
                      videoRef.current.volume = v;
                      videoRef.current.muted = v === 0;
                      setMuted(v === 0);
                    }
                  }}
                  style={{ width: 72 }}
                />
              </div>

              <span style={{ fontSize: 13, fontWeight: 600, marginLeft: 4 }}>
                {fmtTime(currentTime)} / {fmtTime(duration)}
              </span>
              {endsAt && (
                <span style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                  · Endet um {endsAt} Uhr
                </span>
              )}
              {sleepTimer.mode !== 'off' && (
                <span className="tag" style={{ background: 'rgba(245,185,66,0.2)', color: '#ffd166' }}>
                  <Moon size={12} /> Timer aktiv
                </span>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              {nextEpisode && (!party || isPartyHost(party)) && (
                <button className="player-btn" onClick={playNextEpisode}>
                  <SkipForward size={17} /> Nächste Folge
                </button>
              )}
              {airPlayAvailable && (
                <button className="player-btn" onClick={showAirPlay} title="AirPlay">
                  <Airplay size={18} />
                </button>
              )}
              <button className="player-btn" onClick={() => void togglePiP()} title="Bild-in-Bild">
                <PictureInPicture2 size={18} />
              </button>
              <button className="player-btn" onClick={toggleFullscreen} title="Vollbild">
                {isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* In-Player Side Panels */}
      {sidePanel === 'social' && (
        <div className="player-interactive" onClick={(e) => e.stopPropagation()}>
          <FriendsPartyPanel
            inPlayer
            initialTab={socialStartTab}
            currentMedia={partyMediaObj}
            onClose={() => setSidePanel(null)}
            onNavigateTitle={(type, id) => {
              setSidePanel(null);
              onClose();
              window.history.pushState({}, '', `/web/title/${type}/${encodeURIComponent(id)}`);
              window.dispatchEvent(new PopStateEvent('popstate'));
            }}
          />
        </div>
      )}

      {sidePanel === 'sources' && (
        <div className="drawer-backdrop player-interactive" onClick={() => setSidePanel(null)}>
          <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Quellen ({rankedStreams.length})</strong>
              <button className="icon-btn" onClick={() => setSidePanel(null)}><X size={17} /></button>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {rankedStreams.map((s) => {
                const isCur = activeStream?.url === s.url;
                return (
                  <div
                    key={s.id}
                    className="surface"
                    style={{
                      padding: 10,
                      borderColor: isCur ? 'var(--accent)' : undefined,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <div
                      style={{ flex: 1, minWidth: 0, cursor: 'pointer' }}
                      onClick={() => {
                        setActiveStream(s);
                        setSidePanel(null);
                      }}
                    >
                      <div style={{ fontWeight: 700, fontSize: 13.5, display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <span>{s.name}</span>
                        <span className="tag">{s.format}</span>
                      </div>
                      {s.title && <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>{s.title}</div>}
                    </div>
                    <div style={{ display: 'flex', gap: 4 }}>
                      {s.format === 'MP4' && (
                        <button className="icon-btn" title="MP4 herunterladen" onClick={() => void downloadMp4(s)}>
                          <Download size={14} />
                        </button>
                      )}
                      <button
                        className="icon-btn"
                        title="Defekten Link melden"
                        onClick={() => {
                          void api.reportBrokenStream({
                            provider: s.provider,
                            title: request.media.title,
                            contentId: request.media.id,
                            contentType: request.media.type,
                            season: request.season ?? null,
                            episode: request.episode ?? null,
                            streamName: s.name,
                            error: 'Im Web-Player gemeldet',
                          });
                          notify('Link gemeldet', 'ok');
                        }}
                      >
                        <Flag size={13} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {sidePanel === 'subtitles' && (
        <div className="drawer-backdrop player-interactive" onClick={() => setSidePanel(null)}>
          <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Untertitel (inkl. 2. Spur)</strong>
              <button className="icon-btn" onClick={() => setSidePanel(null)}><X size={17} /></button>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div>
                <label style={{ display: 'block', fontSize: 12.5, color: 'var(--text-muted)', marginBottom: 6 }}>
                  1. Untertitel
                </label>
                <select className="input" value={primarySubId} onChange={(e) => setPrimarySubId(e.target.value)}>
                  <option value="">Aus</option>
                  {subTracks.map((t) => (
                    <option key={t.id} value={t.id}>{t.label} ({t.source})</option>
                  ))}
                </select>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: 12.5, color: 'var(--text-muted)', marginBottom: 6 }}>
                  2. Untertitel (gleichzeitig oben drüber)
                </label>
                <select className="input" value={secondarySubId} onChange={(e) => setSecondarySubId(e.target.value)}>
                  <option value="">Aus</option>
                  {subTracks.map((t) => (
                    <option key={t.id} value={t.id}>{t.label} ({t.source})</option>
                  ))}
                </select>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
                  <span>Zeitversatz (Sync)</span>
                  <strong>{subOffsetSec >= 0 ? `+${subOffsetSec.toFixed(1)} s` : `${subOffsetSec.toFixed(1)} s`}</strong>
                </div>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button className="btn btn-secondary btn-sm" onClick={() => setSubOffsetSec((o) => +(o - 0.5).toFixed(1))}>-0,5 s</button>
                  <button className="btn btn-secondary btn-sm" onClick={() => setSubOffsetSec(0)}>0 s</button>
                  <button className="btn btn-secondary btn-sm" onClick={() => setSubOffsetSec((o) => +(o + 0.5).toFixed(1))}>+0,5 s</button>
                </div>
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
                  <span>Schriftgröße</span>
                  <strong>{settings.subtitleSize}%</strong>
                </div>
                <input
                  type="range"
                  min={75}
                  max={160}
                  step={5}
                  value={settings.subtitleSize}
                  onChange={(e) => updateSettings({ subtitleSize: Number(e.target.value) })}
                  style={{ width: '100%' }}
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {sidePanel === 'extras' && (
        <div className="drawer-backdrop player-interactive" onClick={() => setSidePanel(null)}>
          <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
            <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong>Player-Extras</strong>
              <button className="icon-btn" onClick={() => setSidePanel(null)}><X size={17} /></button>
            </div>
            <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 16 }}>
              {hlsLevels.length > 1 && (
                <div>
                  <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 8 }}>Auflösung (HLS)</div>
                  <div className="chip-row">
                    <button
                      className={`chip ${hlsLevelIdx === -1 ? 'active' : ''}`}
                      onClick={() => {
                        setHlsLevelIdx(-1);
                        if (hlsRef.current) hlsRef.current.currentLevel = -1;
                      }}
                    >
                      Auto
                    </button>
                    {hlsLevels.map((lvl) => (
                      <button
                        key={lvl.index}
                        className={`chip ${hlsLevelIdx === lvl.index ? 'active' : ''}`}
                        onClick={() => {
                          setHlsLevelIdx(lvl.index);
                          if (hlsRef.current) hlsRef.current.currentLevel = lvl.index;
                        }}
                      >
                        {lvl.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {hlsAudioTracks.length > 1 && (
                <div>
                  <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 8 }}>Tonspur</div>
                  <div className="chip-row">
                    {hlsAudioTracks.map((t) => (
                      <button
                        key={t.index}
                        className={`chip ${hlsAudioIdx === t.index ? 'active' : ''}`}
                        onClick={() => {
                          setHlsAudioIdx(t.index);
                          if (hlsRef.current) hlsRef.current.audioTrack = t.index;
                        }}
                      >
                        {t.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 8 }}>Geschwindigkeit</div>
                <div className="chip-row">
                  {[0.75, 1, 1.25, 1.5, 1.75, 2].map((r) => (
                    <button key={r} className={`chip ${playbackRate === r ? 'active' : ''}`} onClick={() => changeRate(r)}>
                      {r}×
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 8 }}>Schlaf-Timer</div>
                <div className="chip-row">
                  <button className={`chip ${sleepTimer.mode === 'off' ? 'active' : ''}`} onClick={() => setSleepTimer({ mode: 'off' })}>Aus</button>
                  <button className={`chip ${sleepTimer.mode === 'end' ? 'active' : ''}`} onClick={() => setSleepTimer({ mode: 'end' })}>Ende der Folge</button>
                  {[15, 30, 60, 90].map((m) => (
                    <button
                      key={m}
                      className="chip"
                      onClick={() => {
                        setSleepTimer({ mode: 'minutes', endsAtMs: Date.now() + m * 60_000 });
                        notify(`Schlaf-Timer: ${m} Min.`);
                      }}
                    >
                      {m} Min.
                    </button>
                  ))}
                </div>
              </div>

              <div className="surface" style={{ padding: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <div style={{ fontWeight: 600, fontSize: 14 }}>Nachtmodus</div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Laute Effekte dämpfen, Stimmen anheben</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.nightMode}
                  onChange={(e) => updateSettings({ nightMode: e.target.checked })}
                  style={{ width: 20, height: 20 }}
                />
              </div>

              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 6 }}>
                  <span>Lautstärke-Boost</span>
                  <strong>{Math.round(settings.volumeBoost * 100)}%</strong>
                </div>
                <input
                  type="range"
                  min={1}
                  max={2}
                  step={0.1}
                  value={settings.volumeBoost}
                  onChange={(e) => updateSettings({ volumeBoost: Number(e.target.value) })}
                  style={{ width: '100%' }}
                />
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
