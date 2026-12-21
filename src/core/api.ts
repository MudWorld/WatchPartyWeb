import {
  AddonEntry,
  AuthSession,
  AvatarCatalogItem,
  FriendMessage,
  FriendsState,
  LibraryItem,
  PartyChatMessage,
  PartyMedia,
  PartyPlayback,
  PluginRepoEntry,
  Profile,
  SourceHistoryEntry,
  WatchProgressItem,
  WatchedItem,
} from './types';
import { hydrateKey, lsRemove, lsSet } from './storage';

const SESSION_KEY = 'auth_session';

export class ApiClient {
  private session: AuthSession | null = null;
  private refreshPromise: Promise<AuthSession | null> | null = null;
  private onSessionChange?: (s: AuthSession | null) => void;

  setListener(cb: (s: AuthSession | null) => void) {
    this.onSessionChange = cb;
  }

  getSession(): AuthSession | null {
    return this.session;
  }

  getAccessToken(): string | null {
    return this.session?.access_token ?? null;
  }

  getUserId(): string | null {
    return this.session?.user?.id ?? null;
  }

  getUsername(): string {
    return (
      this.session?.user?.user_metadata?.username ||
      this.session?.user?.email?.split('@')[0] ||
      'WatchParty'
    );
  }

  private setSession(next: AuthSession | null) {
    this.session = next;
    if (next) {
      lsSet(SESSION_KEY, next);
    } else {
      lsRemove(SESSION_KEY);
    }
    this.onSessionChange?.(next);
  }

  /**
   * Restores session from localStorage/IndexedDB, or falls back to the 180-day HttpOnly
   * cookie (/v1/web/session) if iOS Safari purged local web storage after 7+ days.
   */
  async restoreSession(): Promise<AuthSession | null> {
    const stored = await hydrateKey<AuthSession | null>(SESSION_KEY, null);
    if (stored?.refresh_token) {
      this.session = stored;
      const nowSec = Math.floor(Date.now() / 1000);
      if (!stored.expires_at || stored.expires_at - nowSec < 300) {
        const refreshed = await this.refreshAccessToken();
        if (refreshed) return refreshed;
      } else {
        // Ensure HttpOnly cookie stays fresh
        void this.persistSessionCookie(stored);
        this.onSessionChange?.(stored);
        return stored;
      }
    }

    // Fallback: ask server HttpOnly cookie
    try {
      const res = await fetch('/v1/web/session', { credentials: 'same-origin' });
      if (res.ok) {
        const data = await res.json();
        if (data?.authenticated && data.access_token && data.refresh_token && data.user) {
          const restored: AuthSession = {
            access_token: data.access_token,
            refresh_token: data.refresh_token,
            expires_at: data.expires_at || Math.floor(Date.now() / 1000) + 3600,
            user: data.user,
          };
          this.setSession(restored);
          return restored;
        }
      }
    } catch {
      // offline or unreachable: keep stored session if present
      if (stored?.access_token) {
        this.session = stored;
        this.onSessionChange?.(stored);
        return stored;
      }
    }
    return null;
  }

  private async persistSessionCookie(s: AuthSession): Promise<void> {
    try {
      await fetch('/v1/web/session', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${s.access_token}`,
        },
        body: JSON.stringify({ refresh_token: s.refresh_token }),
      });
    } catch {
      // non-fatal
    }
  }

  async login(username: string, password: string): Promise<AuthSession> {
    const res = await fetch('/auth/v1/token?grant_type=password', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: username.trim(), password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      throw new Error(
        res.status === 429
          ? 'Zu viele Anmeldeversuche. Bitte in 15 Minuten noch einmal versuchen.'
          : 'Benutzername oder Passwort stimmt nicht.',
      );
    }
    const next: AuthSession = {
      access_token: data.access_token,
      refresh_token: data.refresh_token,
      expires_at: data.expires_at || Math.floor(Date.now() / 1000) + 3600,
      user: data.user,
    };
    this.setSession(next);
    await this.persistSessionCookie(next);
    return next;
  }

  async register(username: string, password: string, invite: string, device: string): Promise<AuthSession> {
    const res = await fetch('/v1/register', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: username.trim(), password, invite: invite.trim().toUpperCase(), device }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const code = data?.error || 'register_failed';
      const msgs: Record<string, string> = {
        invalid_invite: 'Einladungscode ist ungültig oder abgelaufen.',
        username_taken: 'Dieser Benutzername ist schon vergeben.',
        invalid_username: 'Benutzername: 3–32 Zeichen (Buchstaben, Zahlen, . _ -).',
        weak_password: 'Passwort muss mindestens 8 Zeichen haben.',
        too_many_attempts: 'Zu viele Versuche. Bitte später noch einmal.',
      };
      throw new Error(msgs[code] || 'Registrierung fehlgeschlagen.');
    }
    return this.login(username, password);
  }

  async logout(): Promise<void> {
    const token = this.session?.access_token;
    try {
      if (token) {
        await fetch('/auth/v1/logout', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { Authorization: `Bearer ${token}` },
        });
      }
    } catch {
      // ignore
    }
    try {
      await fetch('/v1/web/session', { method: 'DELETE', credentials: 'same-origin' });
    } catch {
      // ignore
    }
    this.setSession(null);
  }

  async refreshAccessToken(): Promise<AuthSession | null> {
    if (this.refreshPromise) return this.refreshPromise;
    const rt = this.session?.refresh_token;
    if (!rt) return null;
    this.refreshPromise = (async () => {
      try {
        const res = await fetch('/auth/v1/token?grant_type=refresh_token', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: rt }),
        });
        if (!res.ok) return null;
        const data = await res.json();
        if (!data?.access_token) return null;
        const next: AuthSession = {
          access_token: data.access_token,
          refresh_token: data.refresh_token || rt,
          expires_at: data.expires_at || Math.floor(Date.now() / 1000) + 3600,
          user: data.user || this.session!.user,
        };
        this.setSession(next);
        void this.persistSessionCookie(next);
        return next;
      } catch {
        return null;
      } finally {
        this.refreshPromise = null;
      }
    })();
    return this.refreshPromise;
  }

  private async ensureFreshToken(): Promise<string> {
    if (!this.session) throw new Error('Nicht angemeldet');
    const nowSec = Math.floor(Date.now() / 1000);
    if (this.session.expires_at && this.session.expires_at - nowSec < 180) {
      await this.refreshAccessToken();
    }
    if (!this.session) throw new Error('Nicht angemeldet');
    return this.session.access_token;
  }

  async authedFetch(path: string, init: RequestInit = {}): Promise<Response> {
    let token = await this.ensureFreshToken();
    const doReq = (t: string) => {
      const headers = new Headers(init.headers || {});
      headers.set('Authorization', `Bearer ${t}`);
      return fetch(path, { ...init, headers, credentials: 'same-origin' });
    };
    let res = await doReq(token);
    if (res.status === 401) {
      const refreshed = await this.refreshAccessToken();
      if (refreshed?.access_token) {
        token = refreshed.access_token;
        res = await doReq(token);
      }
    }
    return res;
  }

  async rpc<T = unknown>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const res = await this.authedFetch(`/rest/v1/rpc/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(args),
    });
    if (res.status === 204) return undefined as T;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.message || data?.error || `RPC ${name} fehlgeschlagen (${res.status})`);
    }
    return data as T;
  }

  async table<T = unknown>(name: 'addons' | 'plugins' | 'profiles', query = ''): Promise<T[]> {
    const qs = query ? `?${query}` : '';
    const res = await this.authedFetch(`/rest/v1/${name}${qs}`);
    if (!res.ok) return [];
    return (await res.json()) as T[];
  }

  // ---- Account & Server Extras --------------------------------------------

  async getMe(): Promise<{ userId: string; username: string; isAdmin: boolean }> {
    const res = await this.authedFetch('/v1/me');
    if (!res.ok) throw new Error('Konto konnte nicht geladen werden');
    return res.json();
  }

  async changePassword(oldPassword: string, newPassword: string): Promise<void> {
    const res = await this.authedFetch('/v1/password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ oldPassword, newPassword }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(
        data?.error === 'invalid_credentials'
          ? 'Das aktuelle Passwort stimmt nicht.'
          : data?.error === 'weak_password'
            ? 'Das neue Passwort muss mindestens 8 Zeichen haben.'
            : 'Passwort konnte nicht geändert werden.',
      );
    }
  }

  async createInvite(): Promise<string> {
    const res = await this.authedFetch('/v1/invites', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.code) throw new Error('Kein Einladungscode möglich (nur Admin).');
    return data.code;
  }

  async tvLoginInfo(code: string): Promise<{ device: string; platform: string; expiresIn: number }> {
    const res = await this.authedFetch(`/v1/tv-login/info?code=${encodeURIComponent(code)}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error('Code nicht gefunden oder abgelaufen.');
    return data;
  }

  async tvLoginApprove(code: string): Promise<{ ok: boolean; device: string }> {
    const res = await this.authedFetch('/v1/tv-login/approve', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error('TV-Anmeldung fehlgeschlagen.');
    return data;
  }

  async getSection<T = unknown>(section: string): Promise<{ updatedAt: number; data: T } | null> {
    const res = await this.authedFetch(`/v1/data/${encodeURIComponent(section)}`);
    if (res.status === 404) return null;
    if (!res.ok) return null;
    return res.json();
  }

  async putSection<T = unknown>(section: string, data: T): Promise<void> {
    await this.authedFetch(`/v1/data/${encodeURIComponent(section)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data }),
    });
  }

  async getStats(period = ''): Promise<Record<string, unknown>> {
    const qs = period ? `?period=${encodeURIComponent(period)}` : '';
    const res = await this.authedFetch(`/v1/stats/me${qs}`);
    if (!res.ok) throw new Error('Statistik derzeit nicht verfügbar.');
    return res.json();
  }

  async setStatsEnabled(enabled: boolean): Promise<void> {
    await this.authedFetch('/v1/stats/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
  }

  async deleteStats(): Promise<void> {
    await this.authedFetch('/v1/stats/me', { method: 'DELETE' });
  }

  async getPluginStatus(): Promise<{ checkedAt?: string; manifestVersion?: string; providers: Record<string, { status: string; name?: string; failedRuns?: number; lastOk?: string | null }> }> {
    const res = await fetch('/v1/plugin-status', { credentials: 'same-origin' });
    if (!res.ok) return { providers: {} };
    return res.json();
  }

  async getAnimeFiller(malId?: number, title?: string): Promise<{ filler?: number[]; recap?: number[]; mixed?: number[]; episodes?: Record<string, string> }> {
    const qs = new URLSearchParams();
    if (malId) qs.set('mal', String(malId));
    if (title) qs.set('title', title);
    const res = await fetch(`/v1/anime/filler?${qs.toString()}`, { credentials: 'same-origin' });
    if (!res.ok) return {};
    return res.json();
  }

  async reportBrokenStream(payload: Record<string, unknown>): Promise<void> {
    await this.authedFetch('/v1/reports', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ platform: 'web', appVersion: '1.0.0', ...payload }),
    });
  }

  // ---- Web Relay & Safari Stream Tickets ----------------------------------

  async proxyFetch(opts: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    binary?: boolean;
    redirect?: 'follow' | 'manual';
    timeout?: number;
    large?: boolean;
  }): Promise<{ ok: boolean; status: number; url: string; headers: Record<string, string | string[]>; text?: string; bodyBase64?: string }> {
    const res = await this.authedFetch('/v1/web/fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.detail || data?.error || `Relay-Fehler (${res.status})`);
    }
    return data;
  }

  async createStreamTicket(url: string, headers?: Record<string, string>, filename?: string): Promise<{
    ticket: string;
    hlsUrl: string;
    directUrl: string;
    downloadUrl: string;
  }> {
    const res = await this.authedFetch('/v1/web/stream-ticket', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, headers: headers || {}, filename }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ticket) {
      throw new Error(data?.detail || data?.error || 'Stream konnte nicht vorbereitet werden.');
    }
    return data;
  }

  // ---- Sync RPC Shortcuts -------------------------------------------------

  registerDevice(installationId: string, deviceName: string) {
    return this.rpc('register_current_device', {
      p_installation_id: installationId,
      p_client_name: 'Nuvio Web',
      p_client_version: '1.0.0',
      p_platform: 'web',
      p_device_name: deviceName,
    });
  }

  pullProfiles() {
    return this.rpc<Profile[]>('sync_pull_profiles');
  }

  pushProfiles(profiles: Partial<Profile>[]) {
    return this.rpc('sync_push_profiles', { p_profiles: profiles, p_client_max_profiles: 6 });
  }

  verifyProfilePin(profileId: number, pin: string) {
    return this.rpc<Array<{ unlocked: boolean; retry_after_seconds: number }>>('verify_profile_pin', {
      p_profile_id: profileId,
      p_pin: pin,
    });
  }

  setProfilePin(profileId: number, pin: string, currentPin?: string) {
    return this.rpc('set_profile_pin', { p_profile_id: profileId, p_pin: pin, p_current_pin: currentPin });
  }

  clearProfilePin(profileId: number, currentPin?: string) {
    return this.rpc('clear_profile_pin', { p_profile_id: profileId, p_current_pin: currentPin });
  }

  deleteProfileData(profileId: number) {
    return this.rpc('sync_delete_profile_data', { p_profile_id: profileId });
  }

  getAvatarCatalog() {
    return this.rpc<AvatarCatalogItem[]>('get_avatar_catalog');
  }

  uploadCustomAvatar(profileIndex: number, base64Jpeg: string, attach = false) {
    return this.rpc<{ ok: boolean; avatar_url: string }>('profile_avatar_upload', {
      p_profile_index: profileIndex,
      p_image_base64: base64Jpeg,
      p_attach: attach,
    });
  }

  pullWatchProgress(profileId: number) {
    return this.rpc<WatchProgressItem[]>('sync_pull_watch_progress', { p_profile_id: profileId, p_limit: 500 });
  }

  pushWatchProgress(profileId: number, entries: Partial<WatchProgressItem>[]) {
    return this.rpc('sync_push_watch_progress', { p_profile_id: profileId, p_entries: entries });
  }

  deleteWatchProgress(profileId: number, keys: string[]) {
    return this.rpc('sync_delete_watch_progress', { p_profile_id: profileId, p_keys: keys });
  }

  pullWatchedItems(profileId: number) {
    return this.rpc<WatchedItem[]>('sync_pull_watched_items', { p_profile_id: profileId, p_page: 1, p_page_size: 5000 });
  }

  pushWatchedItems(profileId: number, items: Partial<WatchedItem>[]) {
    return this.rpc('sync_push_watched_items', { p_profile_id: profileId, p_items: items });
  }

  deleteWatchedItems(profileId: number, keys: Array<{ content_id: string; season?: number | null; episode?: number | null }>) {
    return this.rpc('sync_delete_watched_items', { p_profile_id: profileId, p_keys: keys });
  }

  pullLibrary(profileId: number) {
    return this.rpc<LibraryItem[]>('sync_pull_library', { p_profile_id: profileId, p_limit: 500, p_offset: 0 });
  }

  pushLibraryItems(profileId: number, items: Partial<LibraryItem>[]) {
    return this.rpc('sync_push_library_items', { p_profile_id: profileId, p_items: items });
  }

  deleteLibraryItems(profileId: number, keys: Array<{ content_id: string; content_type: string }>) {
    return this.rpc('sync_delete_library_items', { p_profile_id: profileId, p_keys: keys });
  }

  pullAddons(profileId: number) {
    return this.table<AddonEntry>('addons', `profile_id=eq.${profileId}&order=sort_order.asc`);
  }

  pushAddons(profileId: number, addons: AddonEntry[]) {
    return this.rpc('sync_push_addons', { p_profile_id: profileId, p_addons: addons });
  }

  pullPlugins(profileId: number) {
    return this.table<PluginRepoEntry>('plugins', `profile_id=eq.${profileId}&order=sort_order.asc`);
  }

  pushPlugins(profileId: number, plugins: PluginRepoEntry[]) {
    return this.rpc('sync_push_plugins', { p_profile_id: profileId, p_plugins: plugins });
  }

  pullCollections(profileId: number) {
    return this.rpc<Array<{ profile_id: number; collections_json: unknown[] }>>('sync_pull_collections', { p_profile_id: profileId });
  }

  pushCollections(profileId: number, collections: unknown[]) {
    return this.rpc('sync_push_collections', { p_profile_id: profileId, p_collections_json: collections });
  }

  pullSettingsBlob(profileId: number, platform = 'web') {
    return this.rpc<Array<{ settings_json: Record<string, unknown>; updated_at: string }>>('sync_pull_profile_settings_blob', {
      p_profile_id: profileId,
      p_platform: platform,
    });
  }

  pushSettingsBlob(profileId: number, settings: Record<string, unknown>, platform = 'web') {
    return this.rpc('sync_push_profile_settings_blob', {
      p_profile_id: profileId,
      p_platform: platform,
      p_settings_json: settings,
    });
  }

  pullProviderCredentials(profileId: number) {
    return this.rpc<Array<{ provider: string; credential_json: Record<string, unknown> }>>('sync_pull_provider_credentials', {
      p_profile_id: profileId,
    });
  }

  pullSourceHistory(profileId: number, contentId: string, season?: number, episode?: number) {
    return this.rpc<SourceHistoryEntry[]>('sync_pull_source_history', {
      p_profile_id: profileId,
      p_content_id: contentId,
      p_season: season ?? null,
      p_episode: episode ?? null,
    });
  }

  pushSourceHistory(profileId: number, entries: Partial<SourceHistoryEntry>[]) {
    return this.rpc('sync_push_source_history', { p_profile_id: profileId, p_entries: entries });
  }

  // ---- Watch Party RPCs ---------------------------------------------------

  partyClock() {
    return this.rpc<number>('watch_party_clock');
  }

  partyCreate(args: {
    device_id: string;
    media: PartyMedia;
    playback?: PartyPlayback | null;
    display_name: string;
    avatar_url?: string | null;
    avatar_color?: string | null;
    profile_index: number;
  }) {
    return this.rpc<Record<string, unknown>>('watch_party_create', {
      p_device_id: args.device_id,
      p_media: args.media,
      p_playback: args.playback ?? null,
      p_display_name: args.display_name,
      p_avatar_url: args.avatar_url ?? null,
      p_avatar_color: args.avatar_color ?? null,
      p_profile_index: args.profile_index,
    });
  }

  partyJoin(args: {
    code: string;
    device_id: string;
    display_name: string;
    avatar_url?: string | null;
    avatar_color?: string | null;
    profile_index: number;
  }) {
    return this.rpc<Record<string, unknown>>('watch_party_join', {
      p_code: args.code,
      p_device_id: args.device_id,
      p_display_name: args.display_name,
      p_avatar_url: args.avatar_url ?? null,
      p_avatar_color: args.avatar_color ?? null,
      p_profile_index: args.profile_index,
    });
  }

  partyPreview(code: string) {
    return this.rpc<Record<string, unknown>>('watch_party_preview', { p_code: code });
  }

  partyHeartbeat(partyId: string, deviceId: string) {
    return this.rpc<Record<string, unknown>>('watch_party_heartbeat', { p_party_id: partyId, p_device_id: deviceId });
  }

  partyUpdate(partyId: string, deviceId: string, media?: PartyMedia | null, playback?: PartyPlayback | null) {
    return this.rpc<Record<string, unknown>>('watch_party_update', {
      p_party_id: partyId,
      p_device_id: deviceId,
      ...(media ? { p_media: media } : {}),
      ...(playback ? { p_playback: playback } : {}),
    });
  }

  partyLeave(partyId: string, deviceId: string) {
    return this.rpc('watch_party_leave', { p_party_id: partyId, p_device_id: deviceId });
  }

  partyEnd(partyId: string, deviceId: string) {
    return this.rpc('watch_party_end', { p_party_id: partyId, p_device_id: deviceId });
  }

  partySetHostOnly(partyId: string, deviceId: string, hostOnly: boolean) {
    return this.rpc<Record<string, unknown>>('watch_party_set_host_only', {
      p_party_id: partyId,
      p_device_id: deviceId,
      p_host_only: hostOnly,
    });
  }

  partyRemoveMember(partyId: string, deviceId: string, memberId: string) {
    return this.rpc<Record<string, unknown>>('watch_party_remove_member', {
      p_party_id: partyId,
      p_device_id: deviceId,
      p_member_id: memberId,
    });
  }

  partySendMessage(partyId: string, deviceId: string, body: string, clientId: string) {
    return this.rpc<{ message?: PartyChatMessage; error?: string }>('watch_party_send_message', {
      p_party_id: partyId,
      p_device_id: deviceId,
      p_body: body,
      p_client_id: clientId,
    });
  }

  partyListMessages(partyId: string, deviceId: string, after = 0) {
    return this.rpc<{ messages?: PartyChatMessage[]; error?: string }>('watch_party_list_messages', {
      p_party_id: partyId,
      p_device_id: deviceId,
      p_after: after,
    });
  }

  // ---- Friends RPCs -------------------------------------------------------

  friendsState(avatarUrl?: string | null) {
    const args: Record<string, unknown> = {};
    if (avatarUrl !== undefined) args.p_avatar_url = avatarUrl;
    return this.rpc<FriendsState>('friends_state', args);
  }

  friendsRequest(username: string) {
    return this.rpc<{ ok?: boolean; friends?: boolean; error?: string }>('friends_request', { p_username: username });
  }

  friendsRespond(userId: string, accept: boolean) {
    return this.rpc<{ ok?: boolean; error?: string }>('friends_respond', { p_user_id: userId, p_accept: accept });
  }

  friendsRemove(userId: string) {
    return this.rpc('friends_remove', { p_user_id: userId });
  }

  friendsSettings(opts: { visibility?: 'all' | 'online' | 'hidden'; share_library?: boolean }) {
    return this.rpc('friends_settings', {
      ...(opts.visibility !== undefined ? { p_visibility: opts.visibility } : {}),
      ...(opts.share_library !== undefined ? { p_share_library: opts.share_library } : {}),
    });
  }

  friendsActivity(args: {
    device_id: string;
    profile_id: number;
    media: PartyMedia | null;
    position_ms?: number;
    duration_ms?: number;
    paused?: boolean;
  }) {
    return this.rpc('friends_activity', {
      p_device_id: args.device_id,
      p_profile_id: args.profile_id,
      p_media: args.media,
      p_position_ms: args.position_ms ?? 0,
      p_duration_ms: args.duration_ms ?? 0,
      p_paused: Boolean(args.paused),
    });
  }

  friendsMessages(userId: string, before?: number) {
    return this.rpc<{ messages: FriendMessage[]; more: boolean }>('friends_messages', {
      p_user_id: userId,
      ...(before ? { p_before: before } : {}),
    });
  }

  friendsSend(userId: string, body: string, clientId: string) {
    return this.rpc<{ message?: FriendMessage; error?: string }>('friends_send', {
      p_user_id: userId,
      p_body: body,
      p_client_id: clientId,
    });
  }

  friendsRead(userId: string) {
    return this.rpc('friends_read', { p_user_id: userId });
  }

  friendsRecommend(userIds: string[], media: PartyMedia, note?: string) {
    return this.rpc('friends_recommend', { p_user_ids: userIds, p_media: media, p_note: note || null });
  }

  friendsRecommendDismiss(metaId: string) {
    return this.rpc('friends_recommend_dismiss', { p_meta_id: metaId });
  }

  friendsSharedList(userId: string) {
    return this.rpc<{ items: Array<{ media: PartyMedia; mine: boolean; added_at: number }> }>('friends_shared_list', {
      p_user_id: userId,
    });
  }

  friendsSharedAdd(userIds: string[], media: PartyMedia) {
    return this.rpc('friends_shared_add', { p_user_ids: userIds, p_media: media });
  }

  friendsSharedRemove(userId: string, metaId: string) {
    return this.rpc('friends_shared_remove', { p_user_id: userId, p_meta_id: metaId });
  }

  friendsHome() {
    return this.rpc<{
      recommended: Array<{ media: PartyMedia; from: string[]; notes: string[] }>;
      watchlists: Array<{ media: PartyMedia; from: string[]; notes: string[] }>;
    }>('friends_home');
  }

  friendsAskJoin(userId: string) {
    return this.rpc<{ ok?: boolean; id?: string; error?: string }>('friends_ask_join', { p_user_id: userId });
  }

  friendsInvite(userId: string, partyId: string, answers?: string) {
    return this.rpc<{ ok?: boolean; error?: string }>('friends_invite', {
      p_user_id: userId,
      p_party_id: partyId,
      ...(answers ? { p_answers: answers } : {}),
    });
  }

  friendsInviteDone(id: string, declined = false) {
    return this.rpc('friends_invite_done', { p_id: id, p_declined: declined });
  }

  friendsProfile(userId: string) {
    return this.rpc<{
      together: { minutes: number; counted: boolean; titles: Array<{ title: string; minutes: number }> };
      for_both: PartyMedia[];
      for_both_ready: boolean;
    }>('friends_profile', { p_user_id: userId });
  }
}

export const api = new ApiClient();
