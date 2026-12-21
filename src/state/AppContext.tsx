import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../core/api';
import { enrichProfileAvatars, toAbsoluteAvatarUrl } from '../core/avatars';
import { realtimeHub } from '../core/realtime';
import { detectDeviceLabel, getOrCreateDeviceId, lsGet, lsSet } from '../core/storage';
import { setTmdbApiKey } from '../core/tmdb';
import { DEFAULT_PLUGIN_MANIFEST } from '../core/pluginRunner';
import {
  isLobbyMedia,
  isNewerPlayback,
  isPartyHost,
  lobbyPartyMedia,
  mediaForPoll,
  partyMediaKey,
  pollWithVote,
} from '../core/partySync';
import {
  ActiveParty,
  AddonEntry,
  AuthSession,
  AvatarCatalogItem,
  FriendMessage,
  FriendsState,
  LibraryItem,
  MediaSummary,
  PartyChatMessage,
  PartyMedia,
  PartyMember,
  PartyMemberStatus,
  PartyPlayback,
  PartyPoll,
  PartyPresence,
  PartyStream,
  PlaybackRequest,
  PluginRepoEntry,
  Profile,
  RemoteDevice,
  SourceLanguageMode,
  WatchProgressItem,
  WatchedItem,
  WebSettings,
  DEFAULT_WEB_SETTINGS,
} from '../core/types';

export interface ToastItem {
  id: number;
  text: string;
  kind?: 'info' | 'ok' | 'err';
  actionLabel?: string;
  onAction?: () => void;
}

interface AppContextValue {
  booting: boolean;
  session: AuthSession | null;
  isAdmin: boolean;
  username: string;
  deviceId: string;
  deviceLabel: string;

  profiles: Profile[];
  avatarCatalog: AvatarCatalogItem[];
  activeProfile: Profile | null;
  profileChosen: boolean;

  watchProgress: WatchProgressItem[];
  watchedItems: WatchedItem[];
  library: LibraryItem[];
  collections: unknown[];
  addons: AddonEntry[];
  plugins: PluginRepoEntry[];
  animeSkipClientId: string;
  tmdbReady: boolean;
  settings: WebSettings;

  // Navigation & overlays
  route: string;
  navigate: (to: string) => void;
  playback: PlaybackRequest | null;
  openPlayer: (req: PlaybackRequest) => void;
  closePlayer: () => void;
  friendsDrawerOpen: boolean;
  setFriendsDrawerOpen: (open: boolean) => void;
  friendsDrawerTab: 'friends' | 'party';
  setFriendsDrawerTab: (tab: 'friends' | 'party') => void;

  // Auth & Profile actions
  login: (username: string, password: string) => Promise<void>;
  register: (username: string, password: string, invite: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshProfiles: () => Promise<Profile[]>;
  selectProfile: (profile: Profile) => Promise<void>;
  switchProfileScreen: () => void;

  // Settings & Sync mutations
  updateSettings: (patch: Partial<WebSettings>) => void;
  syncProgress: (entry: {
    contentId: string;
    contentType: 'movie' | 'series';
    videoId: string;
    season?: number;
    episode?: number;
    positionMs: number;
    durationMs: number;
  }) => Promise<void>;
  resetProgress: (contentId: string, season?: number, episode?: number) => Promise<void>;
  markWatched: (args: {
    contentId: string;
    contentType: 'movie' | 'series';
    title: string;
    season?: number;
    episode?: number;
    watched: boolean;
  }) => Promise<void>;
  isWatched: (contentId: string, season?: number, episode?: number) => boolean;
  isInLibrary: (contentId: string) => boolean;
  toggleLibrary: (media: MediaSummary) => Promise<void>;
  saveAddons: (next: AddonEntry[]) => Promise<void>;
  savePlugins: (next: PluginRepoEntry[]) => Promise<void>;

  // Watch Party
  party: ActiveParty | null;
  partyPlayback: PartyPlayback | null;
  partyPoll: PartyPoll | null;
  partyMessages: PartyChatMessage[];
  partySharedStream: PartyStream | null;
  partyClockOffsetMs: number;
  partyBusy: boolean;
  createParty: (media?: PartyMedia, playback?: PartyPlayback | null) => Promise<ActiveParty | null>;
  joinParty: (code: string) => Promise<ActiveParty | null>;
  leaveParty: () => Promise<void>;
  endParty: () => Promise<void>;
  setPartyHostOnly: (hostOnly: boolean) => Promise<void>;
  removePartyMember: (memberId: string) => Promise<void>;
  partyMoveMedia: (media: PartyMedia, positionMs?: number) => Promise<void>;
  partySendPlayback: (p: Omit<PartyPlayback, 'seq' | 'member_id' | 'at'>) => void;
  partyReportStatus: (status: PartyMemberStatus, mediaKey?: string | null) => void;
  partySendChat: (body: string) => Promise<void>;
  partyStartPoll: (options: PartyMedia[]) => void;
  partyVote: (key: string) => void;
  partyEndPoll: () => void;
  partyShareStream: (stream: PartyStream | null) => void;
  partyFollowMedia: (media: PartyMedia) => void;

  // Friends (profile 1)
  friendsState: FriendsState | null;
  friendsHome: {
    recommended: Array<{ media: PartyMedia; from: string[]; notes: string[] }>;
    watchlists: Array<{ media: PartyMedia; from: string[]; notes: string[] }>;
  };
  friendChats: Record<string, FriendMessage[]>;
  refreshFriends: () => Promise<void>;
  loadFriendChat: (userId: string) => Promise<void>;
  sendFriendMessage: (userId: string, body: string) => Promise<void>;
  markFriendRead: (userId: string) => Promise<void>;
  reportActivity: (media: PartyMedia | null, posMs?: number, durMs?: number, paused?: boolean) => void;
  acceptFriendAsk: (inviteId: string, fromUserId: string) => Promise<void>;

  // Remote Control
  remoteDevices: RemoteDevice[];
  sendRemoteCommand: (deviceId: string, action: string, value?: number, media?: { type: string; id: string; season?: number; episode?: number; title: string; poster?: string }) => void;

  // Chrome / Desktop PWA Install Prompt
  canInstallPwa: boolean;
  promptInstallPwa: () => Promise<boolean>;

  // Toasts
  toasts: ToastItem[];
  notify: (text: string, kind?: 'info' | 'ok' | 'err', actionLabel?: string, onAction?: () => void) => void;
  dismissToast: (id: number) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

function parseRouteFromLocation(): string {
  const path = window.location.pathname.replace(/^\/web\/?/, '');
  return path ? '/' + path : '/';
}

function extractTmdbKey(creds: Array<{ provider: string; credential_json: Record<string, unknown> }>, blob?: Record<string, unknown>): string {
  const tmdb = creds.find((c) => c.provider === 'tmdb')?.credential_json;
  const fromCred = String(tmdb?.api_key || tmdb?.apiKey || tmdb?.tmdb_api_key || '').trim();
  if (fromCred) return fromCred;
  const walk = (node: unknown): string => {
    if (!node || typeof node !== 'object') return '';
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (/tmdb.*key/i.test(k)) {
        if (typeof v === 'string' && v.trim().length > 12) return v.trim();
        if (v && typeof v === 'object' && typeof (v as { value?: unknown }).value === 'string') {
          const sv = String((v as { value: string }).value).trim();
          if (sv.length > 12) return sv;
        }
      }
      const nested = walk(v);
      if (nested) return nested;
    }
    return '';
  };
  return walk(blob);
}

function extractAnimeSkipId(creds: Array<{ provider: string; credential_json: Record<string, unknown> }>, blob?: Record<string, unknown>): string {
  const c = creds.find((x) => x.provider === 'animeskip' || x.provider === 'anime_skip' || x.provider === 'anime-skip')?.credential_json;
  const fromCred = String(c?.client_id || c?.clientId || c?.animeskip_client_id || '').trim();
  if (fromCred) return fromCred;
  const walk = (node: unknown): string => {
    if (!node || typeof node !== 'object') return '';
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (/animeskip.*client/i.test(k)) {
        if (typeof v === 'string' && v.trim()) return v.trim();
        if (v && typeof v === 'object' && typeof (v as { value?: unknown }).value === 'string') {
          const sv = String((v as { value: string }).value).trim();
          if (sv) return sv;
        }
      }
      const nested = walk(v);
      if (nested) return nested;
    }
    return '';
  };
  return walk(blob);
}

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const deviceId = useMemo(() => getOrCreateDeviceId(), []);
  const deviceLabel = useMemo(() => detectDeviceLabel(), []);

  const [booting, setBooting] = useState(true);
  const [session, setSession] = useState<AuthSession | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);

  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [avatarCatalog, setAvatarCatalog] = useState<AvatarCatalogItem[]>([]);
  const avatarCatalogRef = useRef<AvatarCatalogItem[]>([]);
  const [activeProfile, setActiveProfile] = useState<Profile | null>(null);
  const [profileChosen, setProfileChosen] = useState(false);

  const [watchProgress, setWatchProgress] = useState<WatchProgressItem[]>([]);
  const [watchedItems, setWatchedItems] = useState<WatchedItem[]>([]);
  const [library, setLibrary] = useState<LibraryItem[]>([]);
  const [collections, setCollections] = useState<unknown[]>([]);
  const [addons, setAddons] = useState<AddonEntry[]>([]);
  const [plugins, setPlugins] = useState<PluginRepoEntry[]>([]);
  const [animeSkipClientId, setAnimeSkipClientId] = useState('');
  const [tmdbReady, setTmdbReady] = useState(false);
  const [settings, setSettings] = useState<WebSettings>(() => ({
    ...DEFAULT_WEB_SETTINGS,
    ...lsGet<Partial<WebSettings>>('settings_p1', {}),
  }));

  const [route, setRoute] = useState<string>(() => parseRouteFromLocation());
  const [playback, setPlayback] = useState<PlaybackRequest | null>(null);
  const [friendsDrawerOpen, setFriendsDrawerOpen] = useState(false);
  const [friendsDrawerTab, setFriendsDrawerTab] = useState<'friends' | 'party'>('friends');

  // Watch Party state
  const [party, setParty] = useState<ActiveParty | null>(null);
  const [partyPlayback, setPartyPlayback] = useState<PartyPlayback | null>(null);
  const [partyPoll, setPartyPoll] = useState<PartyPoll | null>(null);
  const [partyMessages, setPartyMessages] = useState<PartyChatMessage[]>([]);
  const [partySharedStream, setPartySharedStream] = useState<PartyStream | null>(null);
  const [partyClockOffsetMs, setPartyClockOffsetMs] = useState(0);
  const [partyBusy, setPartyBusy] = useState(false);

  // Friends state
  const [friendsState, setFriendsState] = useState<FriendsState | null>(null);
  const [friendsHome, setFriendsHome] = useState<{
    recommended: Array<{ media: PartyMedia; from: string[]; notes: string[] }>;
    watchlists: Array<{ media: PartyMedia; from: string[]; notes: string[] }>;
  }>({ recommended: [], watchlists: [] });
  const [friendChats, setFriendChats] = useState<Record<string, FriendMessage[]>>({});

  // Remote devices
  const [remoteDevices, setRemoteDevices] = useState<RemoteDevice[]>([]);

  // Chrome / Edge / Android PWA Install Prompt
  const deferredInstallRef = useRef<{ prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> } | null>(null);
  const [canInstallPwa, setCanInstallPwa] = useState(false);

  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      deferredInstallRef.current = e as unknown as { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> };
      setCanInstallPwa(true);
    };
    const onInstalled = () => {
      deferredInstallRef.current = null;
      setCanInstallPwa(false);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const promptInstallPwa = useCallback(async () => {
    const ev = deferredInstallRef.current;
    if (!ev) return false;
    try {
      await ev.prompt();
      const choice = await ev.userChoice;
      if (choice?.outcome === 'accepted') {
        deferredInstallRef.current = null;
        setCanInstallPwa(false);
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  }, []);

  // Toasts
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastSeq = useRef(1);

  const partyRef = useRef<ActiveParty | null>(null);
  partyRef.current = party;
  const partyPlaybackRef = useRef<PartyPlayback | null>(null);
  partyPlaybackRef.current = partyPlayback;
  const partyPollRef = useRef<PartyPoll | null>(null);
  partyPollRef.current = partyPoll;
  const partySharedRef = useRef<PartyStream | null>(null);
  partySharedRef.current = partySharedStream;
  const partySeqRef = useRef(1);
  const partyUnsubRef = useRef<(() => void) | null>(null);
  const partyHeartbeatRef = useRef<number | null>(null);
  const pendingJoinCodeRef = useRef<string | null>(
    new URLSearchParams(window.location.search).get('join')?.trim().toUpperCase() || null,
  );
  const activeProfileRef = useRef<Profile | null>(null);
  activeProfileRef.current = activeProfile;
  const playbackRef = useRef<PlaybackRequest | null>(null);
  playbackRef.current = playback;

  const notify = useCallback((text: string, kind: 'info' | 'ok' | 'err' = 'info', actionLabel?: string, onAction?: () => void) => {
    const id = toastSeq.current++;
    setToasts((prev) => [...prev.slice(-3), { id, text, kind, actionLabel, onAction }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, actionLabel ? 8000 : 4200);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const navigate = useCallback((to: string) => {
    const clean = to.startsWith('/') ? to : '/' + to;
    const full = clean === '/' ? '/web/' : `/web${clean}`;
    if (window.location.pathname !== full) {
      window.history.pushState({}, '', full);
    }
    setRoute(clean);
    const scroller = document.getElementById('app-main');
    if (scroller) scroller.scrollTop = 0;
    else window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
  }, []);

  useEffect(() => {
    const onPop = () => setRoute(parseRouteFromLocation());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const openPlayer = useCallback((req: PlaybackRequest) => {
    setPlayback(req);
  }, []);

  const closePlayer = useCallback(() => {
    setPlayback(null);
  }, []);

  const partyFollowMedia = useCallback(
    (media: PartyMedia) => {
      if (isLobbyMedia(media)) return;
      const type = media.meta_type === 'movie' || media.type === 'movie' ? 'movie' : 'series';
      const summary: MediaSummary = {
        id: media.meta_id,
        imdbId: media.meta_id.startsWith('tt') ? media.meta_id : undefined,
        tmdbId: media.meta_id.startsWith('tmdb:') ? Number(media.meta_id.slice(5)) : undefined,
        type,
        title: media.title || 'Watch Party',
        poster: media.poster || undefined,
        backdrop: media.background || undefined,
        logo: media.logo || undefined,
      };
      setPlayback({
        media: summary,
        season: media.season ?? undefined,
        episode: media.episode ?? undefined,
        episodeTitle: media.episode_title ?? undefined,
        fromParty: true,
      });
    },
    [],
  );

  // ---- Load all synced profile data ---------------------------------------

  const loadProfileData = useCallback(async (profile: Profile) => {
    const pid = profile.profile_index;
    const addonPid = profile.uses_primary_addons ? 1 : pid;
    const pluginPid = profile.uses_primary_plugins ? 1 : pid;

    const localSettings = lsGet<Partial<WebSettings>>(`settings_p${pid}`, {});
    setSettings({ ...DEFAULT_WEB_SETTINGS, ...localSettings });

    const [wp, wi, lib, cols, ads, plgs, creds, webBlob, desktopBlob] = await Promise.all([
      api.pullWatchProgress(pid).catch(() => []),
      api.pullWatchedItems(pid).catch(() => []),
      api.pullLibrary(pid).catch(() => []),
      api.pullCollections(pid).catch(() => []),
      api.pullAddons(addonPid).catch(() => []),
      api.pullPlugins(pluginPid).catch(() => []),
      api.pullProviderCredentials(pid).catch(() => []),
      api.pullSettingsBlob(pid, 'web').catch(() => []),
      // Read-only fallback ONLY to read TMDB key & Anime-Skip Client-ID if not in provider_credentials
      api.pullSettingsBlob(1, 'desktop').catch(() => []),
    ]);

    setWatchProgress(wp);
    setWatchedItems(wi);
    setLibrary(lib);
    setCollections(cols?.[0]?.collections_json || []);
    setAddons(ads);
    setPlugins(
      plgs.length
        ? plgs
        : [{ url: DEFAULT_PLUGIN_MANIFEST, name: 'German Providers', enabled: true, sort_order: 0, repo_type: 'nuvio' }],
    );

    const p1Creds = pid === 1 ? creds : await api.pullProviderCredentials(1).catch(() => []);
    const mergedCreds = [...creds, ...p1Creds];
    const dBlob = desktopBlob?.[0]?.settings_json;
    const tmdbKey = extractTmdbKey(mergedCreds, dBlob);
    if (tmdbKey) {
      setTmdbApiKey(tmdbKey);
      setTmdbReady(true);
    }
    const askId = extractAnimeSkipId(mergedCreds, dBlob);
    if (askId) setAnimeSkipClientId(askId);

    const remoteWebSettings = webBlob?.[0]?.settings_json?.watchparty_web as Partial<WebSettings> | undefined;
    if (remoteWebSettings) {
      const merged = { ...DEFAULT_WEB_SETTINGS, ...remoteWebSettings, ...localSettings };
      setSettings(merged);
      lsSet(`settings_p${pid}`, merged);
    }
  }, []);

  const refreshProfiles = useCallback(async () => {
    const [rawList, rawCatalog] = await Promise.all([
      api.pullProfiles().catch(() => []),
      avatarCatalogRef.current.length
        ? Promise.resolve(avatarCatalogRef.current)
        : api.getAvatarCatalog().catch(() => []),
    ]);
    const catalog = Array.isArray(rawCatalog) ? rawCatalog : [];
    if (catalog.length) {
      avatarCatalogRef.current = catalog;
      setAvatarCatalog(catalog);
    }
    let list = rawList;
    if (!list.length) {
      // Ensure at least Profile 1 exists
      const name = api.getUsername();
      await api.pushProfiles([{ profile_index: 1, name, avatar_color_hex: '#E50914' }]).catch(() => {});
      list = await api.pullProfiles().catch(() => []);
    }
    const enriched = enrichProfileAvatars(list, avatarCatalogRef.current);
    setProfiles(enriched);
    setActiveProfile((prev) =>
      prev ? enriched.find((p) => p.profile_index === prev.profile_index) || prev : prev,
    );
    return enriched;
  }, []);

  const selectProfile = useCallback(
    async (profile: Profile) => {
      setActiveProfile(profile);
      setProfileChosen(true);
      lsSet('active_profile_index', profile.profile_index);
      await loadProfileData(profile);
    },
    [loadProfileData],
  );

  // ---- Boot & Auth restore ------------------------------------------------

  useEffect(() => {
    api.setListener((s) => setSession(s));
    realtimeHub.configure(async () => api.getAccessToken());

    (async () => {
      try {
        const restored = await api.restoreSession();
        if (restored) {
          const [me, profs] = await Promise.all([
            api.getMe().catch(() => ({ userId: restored.user.id, username: api.getUsername(), isAdmin: false })),
            refreshProfiles(),
          ]);
          setIsAdmin(Boolean(me.isAdmin));
          void api.registerDevice(deviceId, deviceLabel).catch(() => {});
          const savedIdx = lsGet<number | null>('active_profile_index', null);
          const match = profs.find((p) => p.profile_index === savedIdx);
          if (match && !match.pin_enabled) {
            await selectProfile(match);
          } else if (profs.length === 1 && !profs[0].pin_enabled) {
            await selectProfile(profs[0]);
          }
        }
      } finally {
        setBooting(false);
      }
    })();
  }, [deviceId, deviceLabel, refreshProfiles, selectProfile]);

  const login = useCallback(
    async (username: string, password: string) => {
      await api.login(username, password);
      const [me, profs] = await Promise.all([
        api.getMe().catch(() => ({ userId: '', username, isAdmin: false })),
        refreshProfiles(),
      ]);
      setIsAdmin(Boolean(me.isAdmin));
      void api.registerDevice(deviceId, deviceLabel).catch(() => {});
      if (profs.length === 1 && !profs[0].pin_enabled) {
        await selectProfile(profs[0]);
      } else {
        setProfileChosen(false);
      }
    },
    [deviceId, deviceLabel, refreshProfiles, selectProfile],
  );

  const register = useCallback(
    async (username: string, password: string, invite: string) => {
      await api.register(username, password, invite, deviceLabel);
      const [me, profs] = await Promise.all([
        api.getMe().catch(() => ({ userId: '', username, isAdmin: false })),
        refreshProfiles(),
      ]);
      setIsAdmin(Boolean(me.isAdmin));
      void api.registerDevice(deviceId, deviceLabel).catch(() => {});
      if (profs.length === 1 && !profs[0].pin_enabled) {
        await selectProfile(profs[0]);
      } else {
        setProfileChosen(false);
      }
    },
    [deviceId, deviceLabel, refreshProfiles, selectProfile],
  );

  const logout = useCallback(async () => {
    if (partyRef.current) {
      await api.partyLeave(partyRef.current.id, deviceId).catch(() => {});
    }
    realtimeHub.stop();
    await api.logout();
    setProfiles([]);
    setActiveProfile(null);
    setProfileChosen(false);
    setParty(null);
    setPartyPlayback(null);
    setPartyPoll(null);
    setPartyMessages([]);
    setFriendsState(null);
    setRemoteDevices([]);
    setPlayback(null);
  }, [deviceId]);

  const switchProfileScreen = useCallback(() => {
    setProfileChosen(false);
  }, []);

  // ---- Settings & Sync Mutations ------------------------------------------

  const updateSettings = useCallback((patch: Partial<WebSettings>) => {
    const pid = activeProfileRef.current?.profile_index || 1;
    setSettings((prev) => {
      const next = { ...prev, ...patch };
      lsSet(`settings_p${pid}`, next);
      void api.pushSettingsBlob(pid, { watchparty_web: next }, 'web').catch(() => {});
      return next;
    });
  }, []);

  const syncProgress = useCallback(
    async (entry: {
      contentId: string;
      contentType: 'movie' | 'series';
      videoId: string;
      season?: number;
      episode?: number;
      positionMs: number;
      durationMs: number;
    }) => {
      const pid = activeProfileRef.current?.profile_index;
      if (!pid) return;
      const nowMs = Date.now();
      const key =
        entry.season != null && entry.episode != null
          ? `${entry.contentId}_s${entry.season}e${entry.episode}`
          : entry.contentId;
      const row: WatchProgressItem = {
        content_id: entry.contentId,
        content_type: entry.contentType,
        video_id: entry.videoId,
        season: entry.season ?? null,
        episode: entry.episode ?? null,
        position: Math.round(entry.positionMs),
        duration: Math.round(entry.durationMs),
        last_watched: nowMs,
        progress_key: key,
        profile_id: pid,
      };
      setWatchProgress((prev) => [row, ...prev.filter((p) => p.progress_key !== key)]);
      await api.pushWatchProgress(pid, [row]).catch(() => {});
      if (row.duration >= 60_000 && row.position >= row.duration * 0.9) {
        setWatchedItems((prev) => {
          const exists = prev.some(
            (w) => w.content_id === row.content_id && (w.season ?? -1) === (row.season ?? -1) && (w.episode ?? -1) === (row.episode ?? -1),
          );
          if (exists) return prev;
          return [
            {
              content_id: row.content_id,
              content_type: row.content_type,
              title: '',
              season: row.season,
              episode: row.episode,
              watched_at: nowMs,
            },
            ...prev,
          ];
        });
      }
    },
    [],
  );

  const resetProgress = useCallback(async (contentId: string, season?: number, episode?: number) => {
    const pid = activeProfileRef.current?.profile_index;
    if (!pid) return;
    const keysToDelete: string[] = [];
    setWatchProgress((prev) => {
      const keep: WatchProgressItem[] = [];
      for (const item of prev) {
        const match =
          item.content_id === contentId &&
          (season == null || item.season === season) &&
          (episode == null || item.episode === episode);
        if (match) keysToDelete.push(item.progress_key);
        else keep.push(item);
      }
      return keep;
    });
    if (season != null && episode != null) {
      const explicit = `${contentId}_s${season}e${episode}`;
      if (!keysToDelete.includes(explicit)) keysToDelete.push(explicit);
    } else if (season == null && episode == null && !keysToDelete.includes(contentId)) {
      keysToDelete.push(contentId);
    }
    await api.deleteWatchProgress(pid, keysToDelete).catch(() => {});
    notify('Schaufortschritt zurückgesetzt', 'ok');
  }, [notify]);

  const isWatched = useCallback(
    (contentId: string, season?: number, episode?: number) => {
      const sk = season ?? -1;
      const ek = episode ?? -1;
      return watchedItems.some(
        (w) => w.content_id === contentId && (w.season ?? -1) === sk && (w.episode ?? -1) === ek,
      );
    },
    [watchedItems],
  );

  const markWatched = useCallback(
    async (args: {
      contentId: string;
      contentType: 'movie' | 'series';
      title: string;
      season?: number;
      episode?: number;
      watched: boolean;
    }) => {
      const pid = activeProfileRef.current?.profile_index;
      if (!pid) return;
      const sk = args.season ?? -1;
      const ek = args.episode ?? -1;
      if (args.watched) {
        const item: WatchedItem = {
          content_id: args.contentId,
          content_type: args.contentType,
          title: args.title,
          season: args.season ?? null,
          episode: args.episode ?? null,
          watched_at: Date.now(),
        };
        setWatchedItems((prev) => [
          item,
          ...prev.filter((w) => !(w.content_id === args.contentId && (w.season ?? -1) === sk && (w.episode ?? -1) === ek)),
        ]);
        await api.pushWatchedItems(pid, [item]).catch(() => {});
      } else {
        setWatchedItems((prev) =>
          prev.filter((w) => !(w.content_id === args.contentId && (w.season ?? -1) === sk && (w.episode ?? -1) === ek)),
        );
        await api
          .deleteWatchedItems(pid, [{ content_id: args.contentId, season: args.season ?? null, episode: args.episode ?? null }])
          .catch(() => {});
      }
    },
    [],
  );

  const isInLibrary = useCallback(
    (contentId: string) => library.some((l) => l.content_id === contentId),
    [library],
  );

  const toggleLibrary = useCallback(
    async (media: MediaSummary) => {
      const pid = activeProfileRef.current?.profile_index;
      if (!pid) return;
      const exists = library.find((l) => l.content_id === media.id);
      if (exists) {
        setLibrary((prev) => prev.filter((l) => l.content_id !== media.id));
        await api.deleteLibraryItems(pid, [{ content_id: exists.content_id, content_type: exists.content_type }]).catch(() => {});
        notify('Aus der Merkliste entfernt');
      } else {
        const item: LibraryItem = {
          content_id: media.id,
          content_type: media.type,
          name: media.title,
          poster: media.poster || null,
          poster_shape: 'POSTER',
          background: media.backdrop || null,
          logo: media.logo || null,
          description: media.overview || null,
          release_info: media.year || null,
          imdb_rating: media.rating || null,
          genres: media.genres || [],
          added_at: Date.now(),
        };
        setLibrary((prev) => [item, ...prev]);
        await api.pushLibraryItems(pid, [item]).catch(() => {});
        notify('Zur Merkliste hinzugefügt', 'ok');
      }
    },
    [library, notify],
  );

  const saveAddons = useCallback(async (next: AddonEntry[]) => {
    const pid = activeProfileRef.current?.uses_primary_addons ? 1 : activeProfileRef.current?.profile_index || 1;
    setAddons(next);
    await api.pushAddons(pid, next);
  }, []);

  const savePlugins = useCallback(async (next: PluginRepoEntry[]) => {
    const pid = activeProfileRef.current?.uses_primary_plugins ? 1 : activeProfileRef.current?.profile_index || 1;
    setPlugins(next);
    await api.pushPlugins(pid, next);
  }, []);

  // ---- Watch Party Session & Realtime -------------------------------------

  const stopPartyChannel = useCallback(() => {
    partyUnsubRef.current?.();
    partyUnsubRef.current = null;
    if (partyHeartbeatRef.current !== null) {
      window.clearInterval(partyHeartbeatRef.current);
      partyHeartbeatRef.current = null;
    }
  }, []);

  const clearPartyState = useCallback(() => {
    stopPartyChannel();
    setParty(null);
    setPartyPlayback(null);
    setPartyPoll(null);
    setPartyMessages([]);
    setPartySharedStream(null);
  }, [stopPartyChannel]);

  const sendPollBroadcast = useCallback((poll: PartyPoll | null) => {
    const cur = partyRef.current;
    if (!cur) return;
    setPartyPoll(poll);
    realtimeHub.broadcast(`realtime:watch-party:${cur.id}`, 'poll', {
      member_id: cur.member_id,
      poll,
    });
  }, []);

  const applyPartySnapshot = useCallback((snap: Record<string, unknown>, keepPresence?: Record<string, PartyPresence>) => {
    const p = snap.party as Record<string, unknown> | undefined;
    if (!p) return null;
    if (typeof snap.server_time_ms === 'number') {
      setPartyClockOffsetMs(snap.server_time_ms - Date.now());
    }
    const members = (snap.members as PartyMember[]) || [];
    const memberId = String(snap.member_id || partyRef.current?.member_id || '');
    const active: ActiveParty = {
      id: String(p.id),
      code: String(p.code),
      pin: (p.pin as string | null) ?? null,
      member_id: memberId,
      host_member_id: (p.host_member_id as string | null) ?? null,
      host_only: Boolean(p.host_only),
      media: p.media as PartyMedia,
      max_members: Number(p.max_members || 8),
      members,
      presence: keepPresence || partyRef.current?.presence || {},
      connected: partyRef.current?.connected || false,
      sharing: partyRef.current?.sharing || false,
    };
    setParty(active);
    if (p.playback && typeof p.playback === 'object') {
      const pb = p.playback as PartyPlayback;
      if (isNewerPlayback(pb, partyPlaybackRef.current)) {
        setPartyPlayback(pb);
        partySeqRef.current = Math.max(partySeqRef.current, (pb.seq || 0) + 1);
      }
    }
    return active;
  }, []);

  const attachPartySession = useCallback(
    (active: ActiveParty) => {
      stopPartyChannel();
      const topic = `realtime:watch-party:${active.id}`;

      void api.partyListMessages(active.id, deviceId, 0).then((res) => {
        if (res?.messages) setPartyMessages(res.messages);
      }).catch(() => {});

      partyUnsubRef.current = realtimeHub.subscribe(topic, {
        presenceKey: active.member_id,
        onStatus: (joined) => {
          setParty((prev) => (prev && prev.id === active.id ? { ...prev, connected: joined } : prev));
          if (joined) {
            realtimeHub.broadcast(topic, 'state_request', { member_id: active.member_id });
            realtimeHub.track(topic, { member_id: active.member_id, status: playbackRef.current ? 'ready' : 'browsing' });
          }
        },
        onBroadcast: (event, payload) => {
          const cur = partyRef.current;
          if (!cur || cur.id !== active.id) return;

          if (event === 'state') {
            const pb = payload as unknown as PartyPlayback;
            if (typeof pb?.position_ms === 'number' && isNewerPlayback(pb, partyPlaybackRef.current)) {
              setPartyPlayback(pb);
              partySeqRef.current = Math.max(partySeqRef.current, (pb.seq || 0) + 1);
            }
            return;
          }
          if (event === 'state_request') {
            if (payload.member_id === cur.member_id) return;
            if (isPartyHost(cur)) {
              if (partyPollRef.current) {
                realtimeHub.broadcast(topic, 'poll', { member_id: cur.member_id, poll: partyPollRef.current });
              }
              if (cur.sharing && partySharedRef.current) {
                realtimeHub.broadcast(topic, 'stream', { member_id: cur.member_id, stream: partySharedRef.current });
              }
            }
            if (partyPlaybackRef.current) {
              realtimeHub.broadcast(topic, 'state', partyPlaybackRef.current as unknown as Record<string, unknown>);
            }
            return;
          }
          if (event === 'status') {
            const st = payload as unknown as PartyPresence;
            if (st?.member_id && st.member_id !== cur.member_id) {
              setParty((prev) =>
                prev ? { ...prev, presence: { ...prev.presence, [st.member_id]: st } } : prev,
              );
            }
            return;
          }
          if (event === 'control') {
            const hostOnly = Boolean(payload.host_only);
            setParty((prev) => (prev ? { ...prev, host_only: hostOnly } : prev));
            notify(hostOnly ? 'Nur der Gastgeber steuert jetzt die Wiedergabe' : 'Alle können wieder steuern');
            return;
          }
          if (event === 'member_joined') {
            void api.partyHeartbeat(cur.id, deviceId).then((snap) => {
              if (snap?.party) applyPartySnapshot(snap, partyRef.current?.presence);
            }).catch(() => {});
            return;
          }
          if (event === 'member_left') {
            const mid = String(payload.member_id || '');
            const reason = String(payload.reason || 'left');
            const nextHost = (payload.host_member_id as string | null) ?? cur.host_member_id;
            if (mid === cur.member_id) {
              notify(reason === 'removed' ? 'Du wurdest aus der Watch Party entfernt' : 'Watch Party verlassen', 'err');
              clearPartyState();
              return;
            }
            const who = cur.members.find((m) => m.id === mid)?.display_name;
            if (who) notify(`${who} hat die Watch Party verlassen`);
            if (mid === cur.host_member_id) {
              setPartyPoll(null);
              setPartySharedStream(null);
            }
            setParty((prev) => {
              if (!prev) return null;
              const nextPresence = { ...prev.presence };
              delete nextPresence[mid];
              return {
                ...prev,
                host_member_id: nextHost,
                members: prev.members.filter((m) => m.id !== mid),
                presence: nextPresence,
              };
            });
            return;
          }
          if (event === 'ended') {
            notify('Die Watch Party wurde beendet');
            clearPartyState();
            return;
          }
          if (event === 'media') {
            const nextMedia = payload.media as PartyMedia | undefined;
            const nextPb = payload.playback as PartyPlayback | undefined;
            if (!nextMedia) return;
            const prevKey = partyMediaKey(cur.media.meta_type, cur.media.meta_id, cur.media.season, cur.media.episode);
            const nextKey = partyMediaKey(nextMedia.meta_type, nextMedia.meta_id, nextMedia.season, nextMedia.episode);
            setParty((prev) => (prev ? { ...prev, media: nextMedia } : prev));
            if (nextPb) {
              setPartyPlayback(nextPb);
              partySeqRef.current = Math.max(partySeqRef.current, (nextPb.seq || 0) + 1);
            } else {
              setPartyPlayback(null);
            }
            if (nextKey !== prevKey) {
              setPartyPoll(null);
              setPartySharedStream(null);
              if (!isLobbyMedia(nextMedia) && !isPartyHost(cur)) {
                notify(`Gastgeber startet: ${nextMedia.title}`, 'info');
                partyFollowMedia(nextMedia);
              }
            }
            return;
          }
          if (event === 'stream') {
            const st = payload.stream as PartyStream | null | undefined;
            setPartySharedStream(st && st.url ? st : null);
            return;
          }
          if (event === 'poll') {
            if (isPartyHost(cur) || payload.member_id !== cur.host_member_id) return;
            const nextPoll = (payload.poll as PartyPoll | null) ?? null;
            const isNew = Boolean(nextPoll && nextPoll.id !== partyPollRef.current?.id);
            setPartyPoll(nextPoll);
            if (isNew) notify('Neue Abstimmung in der Watch Party!', 'info');
            return;
          }
          if (event === 'vote') {
            const curPoll = partyPollRef.current;
            if (!curPoll || !isPartyHost(cur)) return;
            const voter = String(payload.member_id || '');
            const key = String(payload.key || '');
            if (payload.poll_id !== curPoll.id || !cur.members.some((m) => m.id === voter)) return;
            const updated = pollWithVote(curPoll, voter, key);
            sendPollBroadcast(updated);
            return;
          }
          if (event === 'chat') {
            const msg = payload as unknown as PartyChatMessage;
            if (!msg?.id) return;
            setPartyMessages((prev) => {
              if (prev.some((m) => m.id === msg.id || (msg.client_id && m.client_id === msg.client_id))) return prev;
              return [...prev, { ...msg, mine: msg.member_id === cur.member_id }].slice(-120);
            });
          }
        },
      });

      // Keep-alive heartbeat every 90s (server drops after 6 min)
      partyHeartbeatRef.current = window.setInterval(() => {
        const cur = partyRef.current;
        if (!cur) return;
        void api.partyHeartbeat(cur.id, deviceId).then((snap) => {
          if (snap?.error) {
            if (snap.error === 'party_ended' || snap.error === 'party_not_found' || snap.error === 'not_member') {
              clearPartyState();
            }
          } else if (snap?.party) {
            applyPartySnapshot(snap, cur.presence);
          }
        }).catch(() => {});
      }, 90_000);
    },
    [applyPartySnapshot, clearPartyState, deviceId, notify, partyFollowMedia, sendPollBroadcast, stopPartyChannel],
  );

  const createParty = useCallback(
    async (media?: PartyMedia, initialPlayback?: PartyPlayback | null) => {
      const prof = activeProfileRef.current;
      if (!prof) return null;
      setPartyBusy(true);
      try {
        const snap = await api.partyCreate({
          device_id: deviceId,
          media: media || lobbyPartyMedia(),
          playback: initialPlayback ?? null,
          display_name: prof.name || api.getUsername(),
          avatar_url: toAbsoluteAvatarUrl(prof.resolved_avatar_url || prof.avatar_url),
          avatar_color: prof.avatar_color_hex || '#E50914',
          profile_index: prof.profile_index,
        });
        if (snap?.error) {
          notify(`Watch Party konnte nicht gestartet werden (${String(snap.error)})`, 'err');
          return null;
        }
        const active = applyPartySnapshot(snap, {});
        if (active) {
          attachPartySession(active);
          notify(`Watch Party erstellt · Code ${active.code}${active.pin ? ` · PIN ${active.pin}` : ''}`, 'ok');
        }
        return active;
      } catch (e) {
        notify(e instanceof Error ? e.message : 'Watch Party fehlgeschlagen', 'err');
        return null;
      } finally {
        setPartyBusy(false);
      }
    },
    [applyPartySnapshot, attachPartySession, deviceId, notify],
  );

  const joinParty = useCallback(
    async (rawCode: string) => {
      const prof = activeProfileRef.current;
      if (!prof) return null;
      const code = rawCode.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
      if (!code) return null;
      setPartyBusy(true);
      try {
        const snap = await api.partyJoin({
          code,
          device_id: deviceId,
          display_name: prof.name || api.getUsername(),
          avatar_url: toAbsoluteAvatarUrl(prof.resolved_avatar_url || prof.avatar_url),
          avatar_color: prof.avatar_color_hex || '#E50914',
          profile_index: prof.profile_index,
        });
        if (snap?.error) {
          const map: Record<string, string> = {
            party_not_found: 'Raumcode oder PIN nicht gefunden.',
            party_ended: 'Diese Watch Party ist bereits beendet.',
            party_full: 'Diese Watch Party ist leider voll.',
            removed: 'Du wurdest aus dieser Watch Party entfernt.',
            rate_limited: 'Zu viele falsche Codes. Bitte kurz warten.',
          };
          notify(map[String(snap.error)] || `Beitritt fehlgeschlagen (${String(snap.error)})`, 'err');
          return null;
        }
        const active = applyPartySnapshot(snap, {});
        if (active) {
          attachPartySession(active);
          notify(`Watch Party ${active.code} beigetreten!`, 'ok');
          if (!isLobbyMedia(active.media)) {
            partyFollowMedia(active.media);
          } else {
            setFriendsDrawerTab('party');
            setFriendsDrawerOpen(true);
          }
        }
        return active;
      } catch (e) {
        notify(e instanceof Error ? e.message : 'Beitritt fehlgeschlagen', 'err');
        return null;
      } finally {
        setPartyBusy(false);
      }
    },
    [applyPartySnapshot, attachPartySession, deviceId, notify, partyFollowMedia],
  );

  const leaveParty = useCallback(async () => {
    const cur = partyRef.current;
    clearPartyState();
    if (cur) {
      await api.partyLeave(cur.id, deviceId).catch(() => {});
      notify('Watch Party verlassen');
    }
  }, [clearPartyState, deviceId, notify]);

  const endParty = useCallback(async () => {
    const cur = partyRef.current;
    if (!cur) return;
    clearPartyState();
    await api.partyEnd(cur.id, deviceId).catch(() => {});
    notify('Watch Party für alle beendet');
  }, [clearPartyState, deviceId, notify]);

  const setPartyHostOnly = useCallback(
    async (hostOnly: boolean) => {
      const cur = partyRef.current;
      if (!cur) return;
      const snap = await api.partySetHostOnly(cur.id, deviceId, hostOnly).catch(() => null);
      if (snap?.party) applyPartySnapshot(snap, cur.presence);
    },
    [applyPartySnapshot, deviceId],
  );

  const removePartyMember = useCallback(
    async (memberId: string) => {
      const cur = partyRef.current;
      if (!cur) return;
      const snap = await api.partyRemoveMember(cur.id, deviceId, memberId).catch(() => null);
      if (snap?.party) applyPartySnapshot(snap, cur.presence);
    },
    [applyPartySnapshot, deviceId],
  );

  const partyMoveMedia = useCallback(
    async (media: PartyMedia, positionMs = 0) => {
      const cur = partyRef.current;
      if (!cur || !isPartyHost(cur)) return;
      if (partyPollRef.current) sendPollBroadcast(null);
      const nextPb: PartyPlayback = {
        seq: partySeqRef.current++,
        member_id: cur.member_id,
        paused: false,
        position_ms: Math.max(0, Math.round(positionMs)),
        rate: 1,
        at: Date.now() + partyClockOffsetMs,
        media_key: partyMediaKey(media.meta_type, media.meta_id, media.season, media.episode),
        waiting: false,
      };
      setPartyPlayback(nextPb);
      const snap = await api.partyUpdate(cur.id, deviceId, media, nextPb).catch(() => null);
      if (snap?.party) applyPartySnapshot(snap, cur.presence);
    },
    [applyPartySnapshot, deviceId, partyClockOffsetMs, sendPollBroadcast],
  );

  const partySendPlayback = useCallback(
    (p: Omit<PartyPlayback, 'seq' | 'member_id' | 'at'>) => {
      const cur = partyRef.current;
      if (!cur) return;
      if (cur.host_only && !isPartyHost(cur)) return;
      const full: PartyPlayback = {
        ...p,
        seq: partySeqRef.current++,
        member_id: cur.member_id,
        at: Date.now() + partyClockOffsetMs,
      };
      setPartyPlayback(full);
      realtimeHub.broadcast(`realtime:watch-party:${cur.id}`, 'state', full as unknown as Record<string, unknown>);
      void api.partyUpdate(cur.id, deviceId, null, full).catch(() => {});
    },
    [deviceId, partyClockOffsetMs],
  );

  const partyReportStatus = useCallback((status: PartyMemberStatus, mediaKey?: string | null) => {
    const cur = partyRef.current;
    if (!cur) return;
    const payload: PartyPresence = { member_id: cur.member_id, status, media_key: mediaKey ?? null };
    realtimeHub.broadcast(`realtime:watch-party:${cur.id}`, 'status', payload as unknown as Record<string, unknown>);
    realtimeHub.track(`realtime:watch-party:${cur.id}`, payload as unknown as Record<string, unknown>);
  }, []);

  const partySendChat = useCallback(
    async (body: string) => {
      const cur = partyRef.current;
      if (!cur || !body.trim()) return;
      const clientId = `web_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const res = await api.partySendMessage(cur.id, deviceId, body.trim(), clientId);
      if (res?.message) {
        const msg = res.message;
        setPartyMessages((prev) =>
          prev.some((m) => m.id === msg.id) ? prev : [...prev, { ...msg, mine: true }].slice(-120),
        );
      }
    },
    [deviceId],
  );

  const partyStartPoll = useCallback(
    (options: PartyMedia[]) => {
      const cur = partyRef.current;
      if (!cur || !isPartyHost(cur) || options.length < 2 || options.length > 6) return;
      sendPollBroadcast({
        id: `${cur.member_id}-${Date.now()}`,
        host_id: cur.member_id,
        options: options.map(mediaForPoll),
        votes: {},
      });
    },
    [sendPollBroadcast],
  );

  const partyVote = useCallback(
    (key: string) => {
      const cur = partyRef.current;
      const poll = partyPollRef.current;
      if (!cur || !poll) return;
      const next = pollWithVote(poll, cur.member_id, key);
      if (isPartyHost(cur)) {
        sendPollBroadcast(next);
      } else {
        setPartyPoll(next);
        realtimeHub.broadcast(`realtime:watch-party:${cur.id}`, 'vote', {
          member_id: cur.member_id,
          poll_id: poll.id,
          key,
        });
      }
    },
    [sendPollBroadcast],
  );

  const partyEndPoll = useCallback(() => {
    const cur = partyRef.current;
    if (!cur || !isPartyHost(cur) || !partyPollRef.current) return;
    sendPollBroadcast(null);
  }, [sendPollBroadcast]);

  const partyShareStream = useCallback((stream: PartyStream | null) => {
    const cur = partyRef.current;
    if (!cur || !isPartyHost(cur)) return;
    setPartySharedStream(stream);
    setParty((prev) => (prev ? { ...prev, sharing: Boolean(stream) } : prev));
    realtimeHub.broadcast(`realtime:watch-party:${cur.id}`, 'stream', {
      member_id: cur.member_id,
      stream,
    });
  }, []);

  // Auto-join from /web/?join=CODE once profile is selected
  useEffect(() => {
    if (profileChosen && activeProfile && pendingJoinCodeRef.current) {
      const code = pendingJoinCodeRef.current;
      pendingJoinCodeRef.current = null;
      const cleanUrl = window.location.pathname;
      window.history.replaceState({}, '', cleanUrl);
      void joinParty(code);
    }
  }, [profileChosen, activeProfile, joinParty]);

  // ---- Friends Realtime & Helpers (Profil 1 only) -------------------------

  const refreshFriends = useCallback(async () => {
    const prof = activeProfileRef.current;
    if (!prof || prof.profile_index !== 1) return;
    const [st, home] = await Promise.all([
      api.friendsState(toAbsoluteAvatarUrl(prof.resolved_avatar_url || prof.avatar_url) ?? undefined).catch(() => null),
      api.friendsHome().catch(() => ({ recommended: [], watchlists: [] })),
    ]);
    if (st) setFriendsState(st);
    setFriendsHome(home);
  }, []);

  const loadFriendChat = useCallback(async (userId: string) => {
    const res = await api.friendsMessages(userId).catch(() => ({ messages: [], more: false }));
    setFriendChats((prev) => ({ ...prev, [userId]: res.messages || [] }));
  }, []);

  const sendFriendMessage = useCallback(async (userId: string, body: string) => {
    if (!body.trim()) return;
    const clientId = `wf_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const res = await api.friendsSend(userId, body.trim(), clientId);
    if (res?.message) {
      const msg = res.message;
      setFriendChats((prev) => {
        const list = prev[userId] || [];
        if (list.some((m) => m.id === msg.id)) return prev;
        return { ...prev, [userId]: [...list, msg] };
      });
    }
  }, []);

  const markFriendRead = useCallback(async (userId: string) => {
    await api.friendsRead(userId).catch(() => {});
    setFriendsState((prev) =>
      prev
        ? {
            ...prev,
            friends: prev.friends.map((f) => (f.user_id === userId ? { ...f, unread: 0 } : f)),
          }
        : prev,
    );
  }, []);

  const reportActivity = useCallback(
    (media: PartyMedia | null, posMs = 0, durMs = 0, paused = false) => {
      const prof = activeProfileRef.current;
      if (!prof || prof.profile_index !== 1) return;
      void api
        .friendsActivity({
          device_id: deviceId,
          profile_id: prof.profile_index,
          media,
          position_ms: posMs,
          duration_ms: durMs,
          paused,
        })
        .catch(() => {});
    },
    [deviceId],
  );

  const acceptFriendAsk = useCallback(
    async (inviteId: string, fromUserId: string) => {
      let cur = partyRef.current;
      if (!cur) {
        const pb = playbackRef.current;
        const media: PartyMedia = pb
          ? {
              type: pb.media.type,
              meta_id: pb.media.id,
              meta_type: pb.media.type,
              season: pb.season ?? null,
              episode: pb.episode ?? null,
              title: pb.media.title,
              episode_title: pb.episodeTitle ?? null,
              poster: pb.media.poster ?? null,
              background: pb.media.backdrop ?? null,
            }
          : lobbyPartyMedia();
        cur = await createParty(media);
      }
      if (!cur) return;
      await api.friendsInvite(fromUserId, cur.id, inviteId).catch(() => {});
      await refreshFriends();
      notify('Einladung geschickt – Freund tritt automatisch bei!', 'ok');
    },
    [createParty, notify, refreshFriends],
  );

  useEffect(() => {
    if (!session || !profileChosen || !activeProfile) return;
    const uid = session.user.id;
    const unsubs: Array<() => void> = [];

    // 1. Friends channel (profile 1 only)
    if (activeProfile.profile_index === 1) {
      void refreshFriends();
      unsubs.push(
        realtimeHub.subscribe(`realtime:friends:${uid}`, {
          presenceKey: deviceId,
          onBroadcast: (event, payload) => {
            if (event === 'status' || event === 'friend_added' || event === 'friend_removed' || event === 'request' || event === 'invite_closed') {
              void refreshFriends();
              if (event === 'request' && settings.friendsNotifications) {
                notify(`Freundschaftsanfrage von ${String(payload.name || 'jemandem')}`, 'info');
              }
              return;
            }
            if (event === 'invite') {
              void refreshFriends();
              const kind = payload.kind;
              const from = (payload.from as { name?: string })?.name || 'Freund';
              if (kind === 'invite' && payload.answers && typeof payload.code === 'string') {
                notify(`${from} hat zugesagt – trete Watch Party bei!`, 'ok');
                void joinParty(payload.code);
              } else if (kind === 'invite' && typeof payload.code === 'string') {
                const code = payload.code;
                const invId = String(payload.id || '');
                notify(`${from} lädt dich zur Watch Party ein`, 'info', 'Beitreten', () => {
                  if (invId) void api.friendsInviteDone(invId, false);
                  void joinParty(code);
                });
              } else if (kind === 'ask') {
                const invId = String(payload.id || '');
                const fromUid = String((payload.from as { user_id?: string })?.user_id || '');
                notify(`${from} möchte mitgucken`, 'info', 'Ja, starten', () => {
                  void acceptFriendAsk(invId, fromUid);
                });
              }
              return;
            }
            if (event === 'message') {
              const msg = payload as unknown as FriendMessage;
              if (!msg?.id) return;
              const other = msg.mine ? msg.target : msg.sender;
              setFriendChats((prev) => {
                const list = prev[other] || [];
                if (list.some((m) => m.id === msg.id)) return prev;
                return { ...prev, [other]: [...list, msg] };
              });
              if (!msg.mine) {
                void refreshFriends();
              }
              return;
            }
            if (event === 'read' || event === 'read_here') {
              void refreshFriends();
            }
          },
        }),
      );
    }

    // 2. Remote Control channel (all profiles of account)
    unsubs.push(
      realtimeHub.subscribe(`realtime:remote:${uid}`, {
        presenceKey: deviceId,
        onPresenceState: (st) => {
          const list: RemoteDevice[] = [];
          for (const [key, val] of Object.entries(st || {})) {
            if (key === deviceId) continue;
            const meta = val?.metas?.[0] as unknown as RemoteDevice | undefined;
            if (meta) list.push({ ...meta, device_id: key });
          }
          setRemoteDevices(list);
        },
        onPresenceDiff: (diff) => {
          setRemoteDevices((prev) => {
            const map = new Map(prev.map((d) => [d.device_id, d]));
            for (const k of Object.keys(diff.leaves || {})) map.delete(k);
            for (const [k, val] of Object.entries(diff.joins || {})) {
              if (k === deviceId) continue;
              const meta = val?.metas?.[0] as unknown as RemoteDevice | undefined;
              if (meta) map.set(k, { ...meta, device_id: k });
            }
            return [...map.values()];
          });
        },
      }),
    );

    return () => {
      unsubs.forEach((u) => u());
    };
  }, [acceptFriendAsk, activeProfile, deviceId, joinParty, notify, profileChosen, refreshFriends, session, settings.friendsNotifications]);

  const sendRemoteCommand = useCallback(
    (
      targetDeviceId: string,
      action: string,
      value = 0,
      media?: { type: string; id: string; season?: number; episode?: number; title: string; poster?: string },
    ) => {
      const uid = api.getUserId();
      if (!uid) return;
      realtimeHub.broadcast(`realtime:remote:${uid}`, 'cmd', {
        to: targetDeviceId,
        action,
        value,
        ...(media ? { media } : {}),
      });
      notify(action === 'open' ? 'An Gerät gesendet!' : 'Befehl gesendet', 'ok');
    },
    [notify],
  );

  const value: AppContextValue = {
    booting,
    session,
    isAdmin,
    username: api.getUsername(),
    deviceId,
    deviceLabel,
    profiles,
    avatarCatalog,
    activeProfile,
    profileChosen,
    watchProgress,
    watchedItems,
    library,
    collections,
    addons,
    plugins,
    animeSkipClientId,
    tmdbReady,
    settings,
    route,
    navigate,
    playback,
    openPlayer,
    closePlayer,
    friendsDrawerOpen,
    setFriendsDrawerOpen,
    friendsDrawerTab,
    setFriendsDrawerTab,
    login,
    register,
    logout,
    refreshProfiles,
    selectProfile,
    switchProfileScreen,
    updateSettings,
    syncProgress,
    resetProgress,
    markWatched,
    isWatched,
    isInLibrary,
    toggleLibrary,
    saveAddons,
    savePlugins,
    party,
    partyPlayback,
    partyPoll,
    partyMessages,
    partySharedStream,
    partyClockOffsetMs,
    partyBusy,
    createParty,
    joinParty,
    leaveParty,
    endParty,
    setPartyHostOnly,
    removePartyMember,
    partyMoveMedia,
    partySendPlayback,
    partyReportStatus,
    partySendChat,
    partyStartPoll,
    partyVote,
    partyEndPoll,
    partyShareStream,
    partyFollowMedia,
    friendsState,
    friendsHome,
    friendChats,
    refreshFriends,
    loadFriendChat,
    sendFriendMessage,
    markFriendRead,
    reportActivity,
    acceptFriendAsk,
    remoteDevices,
    sendRemoteCommand,
    canInstallPwa,
    promptInstallPwa,
    toasts,
    notify,
    dismissToast,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used within AppProvider');
  return ctx;
}
