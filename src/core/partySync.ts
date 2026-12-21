/**
 * Port of PartySync.kt & PartyPoll.kt (PC 0.2.34 exact wire contract).
 */

import { ActiveParty, PartyMedia, PartyPlayback, PartyPoll } from './types';

export const PARTY_LOBBY_META_ID = 'watchparty:lobby';

export const NUDGE_START_MS = 250;
export const NUDGE_STOP_MS = 80;
export const SEEK_THRESHOLD_MS = 1500;
export const PAUSED_TOLERANCE_MS = 500;
export const NUDGE_FACTOR = 0.05;
export const SEEK_NOTICE_MS = 2000;

export function partyMediaKey(metaType: string, metaId: string, season?: number | null, episode?: number | null): string {
  return [
    String(metaType || '').toLowerCase(),
    String(metaId || ''),
    season != null ? String(season) : '',
    episode != null ? String(episode) : '',
  ].join('|');
}

export function lobbyPartyMedia(title = 'Watch Party'): PartyMedia {
  return {
    type: 'lobby',
    meta_id: PARTY_LOBBY_META_ID,
    meta_type: 'lobby',
    title,
  };
}

export function isLobbyMedia(media?: PartyMedia | null): boolean {
  return !media || media.meta_id === PARTY_LOBBY_META_ID;
}

export function mediaForPoll(media: PartyMedia): PartyMedia {
  return {
    type: media.type,
    meta_id: media.meta_id,
    meta_type: media.meta_type,
    video_id: media.video_id ?? null,
    season: media.season ?? null,
    episode: media.episode ?? null,
    title: media.title,
    episode_title: media.episode_title ?? null,
    poster: media.poster ?? null,
    background: media.background ?? null,
  };
}

export function pollVoteCount(poll: PartyPoll, option: PartyMedia): number {
  const key = partyMediaKey(option.meta_type, option.meta_id, option.season, option.episode);
  return Object.values(poll.votes || {}).filter((v) => v === key).length;
}

export function pollLeader(poll: PartyPoll): PartyMedia | null {
  let best: PartyMedia | null = null;
  let bestCount = 0;
  for (const opt of poll.options) {
    const c = pollVoteCount(poll, opt);
    if (c > bestCount) {
      bestCount = c;
      best = opt;
    }
  }
  return bestCount > 0 ? best : null;
}

export function pollWithVote(poll: PartyPoll, memberId: string, key: string): PartyPoll {
  const valid = poll.options.some(
    (o) => partyMediaKey(o.meta_type, o.meta_id, o.season, o.episode) === key,
  );
  if (!valid) return poll;
  return { ...poll, votes: { ...poll.votes, [memberId]: key } };
}

export function expectedPositionMs(playback: PartyPlayback, nowMs: number, durationMs = 0): number {
  let pos = playback.paused
    ? playback.position_ms
    : playback.position_ms + Math.round(Math.max(0, nowMs - playback.at) * (playback.rate || 1));
  pos = Math.max(0, pos);
  if (durationMs > 0) pos = Math.min(pos, durationMs);
  return pos;
}

export function isNewerPlayback(candidate: PartyPlayback, current: PartyPlayback | null): boolean {
  if (!current) return true;
  if (candidate.seq !== current.seq) return candidate.seq > current.seq;
  return (candidate.member_id || '') > (current.member_id || '');
}

export type SyncCorrection =
  | { kind: 'in_sync' }
  | { kind: 'seek'; positionMs: number }
  | { kind: 'nudge'; rate: number };

export function computeSyncCorrection(
  localPositionMs: number,
  expectedMs: number,
  playback: PartyPlayback,
  nudging: boolean,
): SyncCorrection {
  const drift = localPositionMs - expectedMs;
  const dist = Math.abs(drift);
  if (playback.paused) {
    return dist > PAUSED_TOLERANCE_MS ? { kind: 'seek', positionMs: expectedMs } : { kind: 'in_sync' };
  }
  const threshold = nudging ? NUDGE_STOP_MS : NUDGE_START_MS;
  if (dist > SEEK_THRESHOLD_MS) return { kind: 'seek', positionMs: expectedMs };
  if (dist > threshold) {
    const factor = drift > 0 ? 1 - NUDGE_FACTOR : 1 + NUDGE_FACTOR;
    return { kind: 'nudge', rate: (playback.rate || 1) * factor };
  }
  return { kind: 'in_sync' };
}

export function isPartyHost(party: ActiveParty | null): boolean {
  return Boolean(party && party.member_id === party.host_member_id);
}

export function canControlParty(party: ActiveParty | null): boolean {
  return Boolean(party && (!party.host_only || party.member_id === party.host_member_id));
}
