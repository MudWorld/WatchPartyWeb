export type SourceLanguageMode = 'de' | 'en' | 'both';
export type MediaType = 'movie' | 'series';
export type ListLook = 'cards' | 'minimal';

export interface AuthUser {
  id: string;
  email: string;
  user_metadata?: { username?: string };
}

export interface AuthSession {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  user: AuthUser;
}

export interface Profile {
  id: string;
  user_id: string;
  profile_index: number;
  name: string;
  avatar_color_hex: string;
  uses_primary_addons: boolean;
  uses_primary_plugins: boolean;
  avatar_id?: string | null;
  avatar_url?: string | null;
  resolved_avatar_url?: string | null;
  pin_enabled: boolean;
  pin_locked_until?: string | null;
}

export interface AvatarCatalogItem {
  id: string;
  name?: string;
  display_name?: string;
  category?: string;
  bg_color?: string;
  url?: string;
  image_url?: string;
  storage_path?: string;
  path?: string;
}

export interface WatchProgressItem {
  id?: string;
  content_id: string;
  content_type: string;
  video_id: string;
  season?: number | null;
  episode?: number | null;
  position: number;
  duration: number;
  last_watched: number;
  progress_key: string;
  profile_id?: number;
}

export interface WatchedItem {
  id?: string;
  content_id: string;
  content_type: string;
  title: string;
  season?: number | null;
  episode?: number | null;
  watched_at: number;
}

export interface LibraryItem {
  content_id: string;
  content_type: string;
  name: string;
  poster?: string | null;
  poster_shape?: string;
  background?: string | null;
  logo?: string | null;
  description?: string | null;
  release_info?: string | null;
  imdb_rating?: number | null;
  genres?: string[];
  addon_base_url?: string | null;
  added_at: number;
}

export interface AddonEntry {
  url: string;
  name?: string | null;
  enabled: boolean;
  sort_order: number;
}

export interface PluginRepoEntry {
  url: string;
  name?: string | null;
  enabled: boolean;
  sort_order: number;
  repo_type?: string | null;
}

export interface SourceHistoryEntry {
  content_id: string;
  season?: number | null;
  episode?: number | null;
  provider: string;
  stream_name: string;
  quality: string;
  language: string;
  device: string;
  platform: string;
  watched_ms: number;
}

export interface MediaSummary {
  id: string; // e.g. tt1234567 or tmdb:12345
  tmdbId?: number;
  imdbId?: string;
  type: MediaType;
  title: string;
  originalTitle?: string;
  overview?: string;
  poster?: string;
  backdrop?: string;
  logo?: string;
  year?: string;
  rating?: number;
  genres?: string[];
  runtime?: number;
  sourceLabel?: string;
}

export interface EpisodeInfo {
  season: number;
  episode: number;
  title: string;
  overview?: string;
  still?: string;
  airDate?: string;
  runtime?: number;
}

export interface MediaDetail extends MediaSummary {
  seasons?: Array<{
    seasonNumber: number;
    name: string;
    episodeCount: number;
    poster?: string;
    episodes?: EpisodeInfo[];
  }>;
  cast?: Array<{ id: number; name: string; character?: string; profile?: string }>;
  trailerKey?: string;
  status?: string;
  numberOfSeasons?: number;
  numberOfEpisodes?: number;
  isAnime?: boolean;
}

export interface StreamCandidate {
  id: string;
  name: string;
  title?: string;
  description?: string;
  url: string;
  headers?: Record<string, string>;
  provider: string;
  providerId: string;
  quality: string;
  format: 'MP4' | 'HLS' | 'UNKNOWN';
  language: 'de' | 'de_sub' | 'en' | 'other' | 'unknown';
  isDirect?: boolean;
  partNumber?: number;
  partTotal?: number;
  bingeGroup?: string;
  filename?: string;
  subtitles?: Array<{ url: string; lang: string; label?: string }>;
}

export interface SkipInterval {
  type: 'intro' | 'recap' | 'outro' | 'credits' | 'post_credits';
  startSec: number;
  endSec: number;
  source: 'introdb' | 'aniskip' | 'animeskip';
}

export interface SubtitleTrack {
  id: string;
  label: string;
  lang: string;
  url: string;
  source: string;
}

export interface PartySource {
  info_hash?: string | null;
  file_idx?: number | null;
  filename?: string | null;
  video_size?: number | null;
  binge_group?: string | null;
  addon_id?: string | null;
  name?: string | null;
}

export interface PartyMedia {
  type: string;
  meta_id: string;
  meta_type: string;
  video_id?: string | null;
  season?: number | null;
  episode?: number | null;
  title: string;
  episode_title?: string | null;
  description?: string | null;
  poster?: string | null;
  background?: string | null;
  logo?: string | null;
  source?: PartySource | null;
}

export interface PartyStream {
  media_key: string;
  url: string;
  headers?: Record<string, string>;
  name?: string | null;
  description?: string | null;
  addon_name?: string;
  addon_id?: string;
  filename?: string | null;
  stream_type?: string | null;
}

export interface PartyPlayback {
  seq: number;
  member_id?: string | null;
  paused: boolean;
  position_ms: number;
  rate: number;
  at: number;
  media_key?: string | null;
  waiting?: boolean;
}

export interface PartyMember {
  id: string;
  display_name: string;
  avatar_url?: string | null;
  avatar_color?: string | null;
}

export type PartyMemberStatus = 'browsing' | 'loading' | 'buffering' | 'ready' | 'behind';

export interface PartyPresence {
  member_id: string;
  status: PartyMemberStatus;
  media_key?: string | null;
  behind_ms?: number | null;
}

export interface PartyPoll {
  id: string;
  host_id: string;
  options: PartyMedia[];
  votes: Record<string, string>;
}

export interface ActiveParty {
  id: string;
  code: string;
  pin?: string | null;
  member_id: string;
  host_member_id: string | null;
  host_only: boolean;
  media: PartyMedia;
  max_members: number;
  members: PartyMember[];
  presence: Record<string, PartyPresence>;
  connected: boolean;
  sharing: boolean;
}

export interface PartyChatMessage {
  id: number;
  member_id: string;
  name: string;
  avatar_url?: string | null;
  avatar_color?: string | null;
  body: string;
  client_id?: string | null;
  sent_at: number;
  mine?: boolean;
}

export interface FriendPerson {
  user_id: string;
  name: string;
  avatar_url?: string | null;
  avatar_color?: string | null;
}

export interface FriendActivity {
  media: PartyMedia;
  position_ms: number;
  duration_ms: number;
  paused: boolean;
  at?: number;
  at_ms?: number;
}

export interface FriendLastWatched {
  media: PartyMedia;
  at: number;
}

export interface FriendEntry extends FriendPerson {
  status?: 'watching' | 'online' | 'offline';
  online?: boolean;
  last_seen_ms?: number | null;
  activity?: FriendActivity | null;
  last_watched?: FriendLastWatched | null;
  last_media?: PartyMedia | null;
  last_media_ms?: number;
  party?: string[] | null;
  can_ask?: boolean;
  unread: number;
}

export interface FriendInvite {
  id: string;
  kind: 'invite' | 'ask';
  from: FriendPerson;
  code?: string;
  media?: PartyMedia | null;
  created_at: number;
  answers?: string;
}

export interface FriendMessage {
  id: number;
  sender: string;
  target: string;
  kind: 'text' | 'recommend';
  body: string;
  media?: PartyMedia | null;
  client_id?: string | null;
  sent_at: number;
  read?: boolean;
  mine: boolean;
}

export interface FriendsState {
  me: FriendPerson & { visibility: 'all' | 'online' | 'hidden'; share_library: boolean };
  friends: FriendEntry[];
  incoming: FriendPerson[];
  outgoing: FriendPerson[];
  invites: FriendInvite[];
  server_time_ms: number;
}

export interface RemotePlaying {
  title: string;
  position_ms: number;
  duration_ms: number;
  paused: boolean;
}

export interface RemoteDevice {
  device_id: string;
  name: string;
  platform: string;
  playing?: RemotePlaying | null;
}

export interface LiveTVPlaylist {
  url: string;
  name: string;
  epgUrl?: string | null;
  channelCount?: number;
  lastRefreshEpochMs?: number;
}

export interface LiveTVChannel {
  id: string;
  name: string;
  url: string;
  logo?: string;
  group?: string;
  tvgId?: string;
  playlistUrl: string;
  headers?: Record<string, string>;
}

export interface LiveTVProgramme {
  channelId: string;
  title: string;
  desc?: string;
  startMs: number;
  stopMs: number;
}

export interface WebSettings {
  sourceLanguage: SourceLanguageMode;
  autoPlaySmart: boolean;
  silentFallback: boolean;
  skipIntroButton: boolean;
  autoSkipIntro: boolean;
  autoSkipRecap: boolean;
  autoSkipOutro: boolean;
  autoSkipCredits: boolean;
  showFillerBadges: boolean;
  skipFillerEpisodes: boolean;
  autoSubtitles: boolean;
  subtitleSize: number;
  nightMode: boolean;
  volumeBoost: number; // 1.0 - 2.0
  friendsLook: ListLook;
  partyLook: ListLook;
  friendsNotifications: boolean;
  sharePartyStream: boolean;
}

export const DEFAULT_WEB_SETTINGS: WebSettings = {
  sourceLanguage: 'de',
  autoPlaySmart: true,
  silentFallback: true,
  skipIntroButton: true,
  autoSkipIntro: false,
  autoSkipRecap: false,
  autoSkipOutro: false,
  autoSkipCredits: false,
  showFillerBadges: true,
  skipFillerEpisodes: false,
  autoSubtitles: true,
  subtitleSize: 100,
  nightMode: false,
  volumeBoost: 1,
  friendsLook: 'cards',
  partyLook: 'cards',
  friendsNotifications: true,
  sharePartyStream: false,
};

export interface PlaybackRequest {
  media: MediaSummary;
  season?: number;
  episode?: number;
  episodeTitle?: string;
  episodes?: EpisodeInfo[];
  startPositionSec?: number;
  languageOverride?: SourceLanguageMode;
  preselectedStream?: StreamCandidate;
  liveChannel?: LiveTVChannel;
  liveChannels?: LiveTVChannel[];
  fromParty?: boolean;
}
