import { describe, expect, it } from 'vitest';
import { avatarCatalogUrl, contrastTextColor, resolveProfileAvatarUrl } from './avatars';
import {
  classifyStreamFormat,
  classifyStreamLanguage,
  findNextSplitPart,
  matchPartySource,
  parsePartInfo,
  rankStreams,
} from './smartStreams';
import {
  computeSyncCorrection,
  expectedPositionMs,
  isLobbyMedia,
  lobbyPartyMedia,
  partyMediaKey,
  pollLeader,
  pollWithVote,
} from './partySync';
import { activeCueText, parseSubtitles } from './subtitles';
import { skipLabelFor } from './skipIntro';
import { PartyPoll, StreamCandidate } from './types';

const makeStream = (partial: Partial<StreamCandidate>): StreamCandidate => ({
  id: partial.id || 's1',
  name: partial.name || 'Aniworld · Deutsch · voe.sx',
  url: partial.url || 'https://cdn.example/video.mp4',
  provider: partial.provider || 'Aniworld',
  providerId: partial.providerId || 'aniworld',
  quality: partial.quality || '1080p',
  format: partial.format || 'MP4',
  language: partial.language || 'de',
  ...partial,
});

describe('SmartStreamSelector & PartySourceMatch', () => {
  it('classifies MP4, HLS, language, and split parts', () => {
    expect(classifyStreamFormat('https://x.com/master.m3u8')).toBe('HLS');
    expect(classifyStreamFormat('https://x.com/video.mp4?token=1')).toBe('MP4');
    expect(classifyStreamLanguage('Serienstream · Deutsch · voe.sx')).toBe('de');
    expect(classifyStreamLanguage('Aniworld · Japanisch, dt. UT · voe.sx')).toBe('de_sub');
    expect(classifyStreamLanguage('Movy · Englisch · 1080p')).toBe('en');
    expect(parsePartInfo('Aniworld · Deutsch · Teil 2/2')).toEqual({ part: 2, total: 2 });
  });

  it('prefers MP4 over HLS and pushes Teil 2/2 behind Teil 1/2', () => {
    const hls = makeStream({ id: 'hls', format: 'HLS', url: 'https://x/a.m3u8' });
    const mp4 = makeStream({ id: 'mp4', format: 'MP4', url: 'https://x/a.mp4' });
    const part2 = makeStream({ id: 'p2', format: 'MP4', partNumber: 2, partTotal: 2, name: 'Aniworld · Deutsch · Teil 2/2' });
    const ranked = rankStreams([part2, hls, mp4], { profileId: 1, langMode: 'de' });
    expect(ranked[0].id).toBe('mp4');
    expect(ranked[ranked.length - 1].id).toBe('p2');
  });

  it('finds Teil 2/2 for split episodes', () => {
    const p1 = makeStream({ id: 'p1', partNumber: 1, partTotal: 2 });
    const p2 = makeStream({ id: 'p2', partNumber: 2, partTotal: 2 });
    expect(findNextSplitPart(p1, [p1, p2])?.id).toBe('p2');
  });

  it('matches host Watch Party source by exact label or provider+language', () => {
    const s1 = makeStream({ id: 's1', name: 'Serienstream · Deutsch · voe.sx' });
    const s2 = makeStream({ id: 's2', name: 'Serienstream · Deutsch · vidmoly.to' });
    expect(matchPartySource({ name: 'Serienstream · Deutsch · voe.sx' }, [s2, s1])?.id).toBe('s1');
    expect(matchPartySource({ name: 'Serienstream · Deutsch · dood.re' }, [s2])?.id).toBe('s2');
  });
});

describe('PartySync & PartyPoll (PC 0.2.34 protocol)', () => {
  it('computes expected position and nudge vs seek correction', () => {
    const pb = { seq: 1, paused: false, position_ms: 10_000, rate: 1, at: 1000 };
    expect(expectedPositionMs(pb, 6000)).toBe(15_000);
    expect(computeSyncCorrection(15_050, 15_000, pb, false)).toEqual({ kind: 'in_sync' });
    expect(computeSyncCorrection(14_400, 15_000, pb, false)).toEqual({ kind: 'nudge', rate: 1.05 });
    expect(computeSyncCorrection(12_000, 15_000, pb, false)).toEqual({ kind: 'seek', positionMs: 15_000 });
  });

  it('handles lobby sentinel and poll voting', () => {
    expect(isLobbyMedia(lobbyPartyMedia())).toBe(true);
    const optA = { type: 'movie', meta_id: 'tt1', meta_type: 'movie', title: 'Film A' };
    const optB = { type: 'movie', meta_id: 'tt2', meta_type: 'movie', title: 'Film B' };
    let poll: PartyPoll = { id: 'p1', host_id: 'm1', options: [optA, optB], votes: {} };
    poll = pollWithVote(poll, 'm1', partyMediaKey('movie', 'tt2'));
    poll = pollWithVote(poll, 'm2', partyMediaKey('movie', 'tt2'));
    poll = pollWithVote(poll, 'm3', partyMediaKey('movie', 'tt1'));
    expect(pollLeader(poll)?.meta_id).toBe('tt2');
  });
});

describe('Subtitles & SkipIntro labels', () => {
  it('parses SRT and VTT subtitles and applies time offset', () => {
    const srt = '1\n00:00:01,000 --> 00:00:04,000\nHallo <i>Welt</i>\n\n2\n00:00:05,000 --> 00:00:08,000\nZweite Zeile';
    const cues = parseSubtitles(srt);
    expect(cues).toHaveLength(2);
    expect(activeCueText(cues, 2.0, 0)).toBe('Hallo Welt');
    expect(activeCueText(cues, 2.0, 1.5)).toBe('');
  });

  it('returns exact German skip labels matching Android TV & PC 0.2.34', () => {
    expect(skipLabelFor('intro')).toBe('Intro überspringen');
    expect(skipLabelFor('recap')).toBe('Rückblick überspringen');
    expect(skipLabelFor('outro')).toBe('Ende überspringen');
    expect(skipLabelFor('credits')).toBe('Abspann überspringen');
    expect(skipLabelFor('post_credits')).toBe('Zur Abspannszene');
  });
});

describe('Avatar resolution & contrast', () => {
  it('resolves catalog avatar_id via storage_path and prefers custom avatar_url', () => {
    const catalog = [
      { id: 'avatar_jack_sparrow', display_name: 'Jack Sparrow', storage_path: 'avatar_jack_sparrow_1772786396797.png', bg_color: '#F8F8F8' },
    ];
    expect(avatarCatalogUrl(catalog[0])).toBe('/storage/v1/object/public/avatars/avatar_jack_sparrow_1772786396797.png');
    expect(resolveProfileAvatarUrl({ avatar_id: 'avatar_jack_sparrow', avatar_url: null }, catalog)).toBe(
      '/storage/v1/object/public/avatars/avatar_jack_sparrow_1772786396797.png',
    );
    expect(
      resolveProfileAvatarUrl({ avatar_id: 'avatar_jack_sparrow', avatar_url: 'https://sync.mudworld.space/storage/v1/object/public/avatars/custom-123.jpg' }, catalog),
    ).toBe('https://sync.mudworld.space/storage/v1/object/public/avatars/custom-123.jpg');
    expect(contrastTextColor('#F8F8F8')).toBe('#11131d');
    expect(contrastTextColor('#1E88E5')).toBe('#ffffff');
  });
});
