import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Crown,
  Eye,
  LayoutGrid,
  List,
  LogOut,
  MessageSquare,
  MoreVertical,
  Play,
  Plus,
  Send,
  Trash2,
  UserPlus,
  Users,
  Vote,
  X,
} from 'lucide-react';
import { useApp } from '../state/AppContext';
import { contrastTextColor } from '../core/avatars';
import { api } from '../core/api';
import { searchTmdb } from '../core/tmdb';
import { isLobbyMedia, isPartyHost, partyMediaKey, pollLeader, pollVoteCount } from '../core/partySync';
import { FriendEntry, MediaSummary, PartyMedia } from '../core/types';

interface FriendsPartyPanelProps {
  inPlayer?: boolean;
  docked?: boolean;
  initialTab?: 'friends' | 'party';
  currentMedia?: PartyMedia;
  onClose: () => void;
  onNavigateTitle?: (type: 'movie' | 'series', id: string) => void;
}

function isFriendOnline(f: FriendEntry): boolean {
  return f.status === 'watching' || f.status === 'online' || Boolean(f.online);
}

function friendLastMedia(f: FriendEntry): PartyMedia | null {
  return f.last_watched?.media || f.last_media || null;
}

function fmtMediaShort(m: PartyMedia): string {
  if (m.season != null && m.episode != null) {
    return `${m.title} · S${m.season} E${m.episode}`;
  }
  return m.title;
}

function fmtRelative(ms?: number | null): string {
  if (!ms) return '';
  const now = new Date();
  const d = new Date(ms);
  const diffMin = Math.floor((Date.now() - ms) / 60_000);
  if (diffMin < 1) return 'gerade eben';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const sameDay =
    now.getFullYear() === d.getFullYear() &&
    now.getMonth() === d.getMonth() &&
    now.getDate() === d.getDate();
  if (sameDay) return `heute um ${hh}:${mm}`;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  const isYesterday =
    y.getFullYear() === d.getFullYear() &&
    y.getMonth() === d.getMonth() &&
    y.getDate() === d.getDate();
  if (isYesterday) return `gestern um ${hh}:${mm}`;
  const dd = String(d.getDate()).padStart(2, '0');
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  return `am ${dd}.${mo}. um ${hh}:${mm}`;
}

export const FriendsPartyPanel: React.FC<FriendsPartyPanelProps> = ({
  inPlayer = false,
  docked = false,
  initialTab,
  currentMedia,
  onClose,
  onNavigateTitle,
}) => {
  const {
    activeProfile,
    settings,
    updateSettings,
    library,
    navigate,
    openPlayer,
    notify,
    party,
    partyPoll,
    partyMessages,
    partyBusy,
    createParty,
    joinParty,
    leaveParty,
    endParty,
    setPartyHostOnly,
    removePartyMember,
    partyMoveMedia,
    partySendChat,
    partyStartPoll,
    partyVote,
    partyEndPoll,
    partyFollowMedia,
    friendsState,
    friendChats,
    refreshFriends,
    loadFriendChat,
    sendFriendMessage,
    markFriendRead,
    acceptFriendAsk,
  } = useApp();

  const isMainProfile = activeProfile?.profile_index === 1;
  const [tab, setTab] = useState<'friends' | 'party'>(initialTab || (party || !isMainProfile ? 'party' : 'friends'));
  const [partySubTab, setPartySubTab] = useState<'room' | 'poll' | 'chat'>('room');

  // Party join & chat
  const [joinCode, setJoinCode] = useState('');
  const [partyInput, setPartyInput] = useState('');

  // Poll creation
  const [pollCreatorOpen, setPollCreatorOpen] = useState(false);
  const [pollSelected, setPollSelected] = useState<PartyMedia[]>([]);
  const [pollSearch, setPollSearch] = useState('');
  const [pollHits, setPollHits] = useState<MediaSummary[]>([]);

  // Friends subviews
  const [addFriendName, setAddFriendName] = useState('');
  const [menuFriendId, setMenuFriendId] = useState<string | null>(null);
  const [selectedFriend, setSelectedFriend] = useState<FriendEntry | null>(null);
  const [friendSubTab, setFriendSubTab] = useState<'chat' | 'together'>('chat');
  const [friendMsgInput, setFriendMsgInput] = useState('');
  const [togetherData, setTogetherData] = useState<{
    together?: { minutes: number; counted: boolean; titles: Array<{ title: string; minutes: number }> };
    for_both?: PartyMedia[];
    for_both_ready?: boolean;
    shared?: Array<{ media: PartyMedia; mine: boolean; added_at: number }>;
  } | null>(null);

  useEffect(() => {
    if (tab === 'friends' && isMainProfile) {
      void refreshFriends();
    }
  }, [tab, isMainProfile, refreshFriends]);

  useEffect(() => {
    if (partyPoll && partySubTab === 'room') {
      // keep user informed via badge
    }
  }, [partyPoll, partySubTab]);

  // Search TMDB for Poll options
  useEffect(() => {
    if (!pollCreatorOpen || pollSearch.trim().length < 2) {
      setPollHits([]);
      return;
    }
    const t = window.setTimeout(() => {
      void searchTmdb(pollSearch, settings.sourceLanguage).then(setPollHits);
    }, 300);
    return () => window.clearTimeout(t);
  }, [pollCreatorOpen, pollSearch, settings.sourceLanguage]);

  // Load Friend Chat & Together tab
  useEffect(() => {
    if (!selectedFriend) return;
    void loadFriendChat(selectedFriend.user_id);
    void markFriendRead(selectedFriend.user_id);
  }, [selectedFriend, loadFriendChat, markFriendRead]);

  useEffect(() => {
    if (!selectedFriend || friendSubTab !== 'together') return;
    let alive = true;
    const load = async () => {
      const [prof, shared] = await Promise.all([
        api.friendsProfile(selectedFriend.user_id).catch(() => null),
        api.friendsSharedList(selectedFriend.user_id).catch(() => ({ items: [] })),
      ]);
      if (!alive) return;
      setTogetherData({
        together: prof?.together,
        for_both: prof?.for_both || [],
        for_both_ready: prof?.for_both_ready ?? true,
        shared: shared.items || [],
      });
      if (prof && !prof.for_both_ready) {
        window.setTimeout(() => {
          if (alive) void load();
        }, 2500);
      }
    };
    void load();
    return () => {
      alive = false;
    };
  }, [selectedFriend, friendSubTab]);

  const openTitleFromPanel = (type: string, id: string) => {
    const t: 'movie' | 'series' = type === 'movie' ? 'movie' : 'series';
    if (onNavigateTitle) {
      onNavigateTitle(t, id);
    } else {
      onClose();
      navigate(`/title/${t}/${encodeURIComponent(id)}`);
    }
  };

  const inviteFriendToParty = async (friend: FriendEntry) => {
    let cur = party;
    if (!cur) {
      cur = await createParty(currentMedia);
    }
    if (!cur) return;
    await api.friendsInvite(friend.user_id, cur.id).catch(() => {});
    notify(`Einladung an ${friend.name} gesendet!`, 'ok');
    setMenuFriendId(null);
  };

  const askFriendToJoin = async (friend: FriendEntry) => {
    const res: { ok?: boolean; id?: string; error?: string } = await api.friendsAskJoin(friend.user_id).catch(() => ({ error: 'failed' }));
    if (res?.ok) notify(`Anfrage an ${friend.name} gesendet – du trittst bei, sobald er zusagt!`, 'ok');
    else notify(res?.error === 'cannot_answer' ? `${friend.name} schaut auf einem Gerät ohne Freunde-Menü.` : 'Anfrage gerade nicht möglich.', 'err');
    setMenuFriendId(null);
  };

  const copyShareLink = () => {
    if (!party) return;
    const url = `${window.location.origin}/party/${party.code}`;
    void navigator.clipboard?.writeText(url).catch(() => {});
    notify(`Einladungs-Link kopiert (${party.code})`, 'ok');
  };

  const startPollWinner = async (winner: PartyMedia) => {
    if (!party || !isPartyHost(party)) return;
    await partyMoveMedia(winner, 0);
    partyFollowMedia(winner);
    onClose();
  };

  const host = isPartyHost(party);
  const pollLeaderMedia = partyPoll ? pollLeader(partyPoll) : null;

  const panelInner = (
      <div className={docked ? 'drawer-docked' : 'drawer-panel'} onClick={(e) => e.stopPropagation()}>
        {/* Top Switcher: Freunde | Watch Party (PC 0.2.34) */}
        <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'inline-flex', background: 'rgba(255,255,255,0.07)', borderRadius: 10, padding: 3 }}>
            {isMainProfile && (
              <button
                onClick={() => {
                  setTab('friends');
                  setSelectedFriend(null);
                }}
                style={{
                  padding: '6px 12px',
                  borderRadius: 8,
                  fontSize: 13,
                  fontWeight: 700,
                  background: tab === 'friends' ? '#fff' : 'transparent',
                  color: tab === 'friends' ? '#0d0f14' : 'var(--text-muted)',
                }}
              >
                Freunde
              </button>
            )}
            <button
              onClick={() => setTab('party')}
              style={{
                padding: '6px 12px',
                borderRadius: 8,
                fontSize: 13,
                fontWeight: 700,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                background: tab === 'party' ? '#fff' : 'transparent',
                color: tab === 'party' ? '#0d0f14' : 'var(--text-muted)',
              }}
            >
              {party && <span className="live-dot" />}
              Watch Party
            </button>
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            {/* Look toggle: Kinokarten vs Minimalistisch (separately for Friends & Party!) */}
            <button
              className="icon-btn"
              title="Ansicht wechseln: Kinokarten / Minimalistisch"
              onClick={() => {
                if (tab === 'friends') {
                  updateSettings({ friendsLook: settings.friendsLook === 'cards' ? 'minimal' : 'cards' });
                } else {
                  updateSettings({ partyLook: settings.partyLook === 'cards' ? 'minimal' : 'cards' });
                }
              }}
            >
              {(tab === 'friends' ? settings.friendsLook : settings.partyLook) === 'cards' ? (
                <LayoutGrid size={16} />
              ) : (
                <List size={16} />
              )}
            </button>
            <button className="icon-btn" onClick={onClose}><X size={17} /></button>
          </div>
        </div>

        {/* ===================== WATCH PARTY TAB ===================== */}
        {tab === 'party' && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            {!party ? (
              <div style={{ padding: 16, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 14 }}>
                <div className="surface" style={{ padding: 16 }}>
                  <h3 style={{ margin: '0 0 6px' }}>Neue Watch Party</h3>
                  <p style={{ margin: '0 0 12px', fontSize: 13, color: 'var(--text-muted)' }}>
                    {currentMedia && !isLobbyMedia(currentMedia)
                      ? `Starte eine Runde für „${currentMedia.title}“.`
                      : 'Starte einen Warteraum mit Raumcode, Chat und Abstimmung. Sobald du etwas abspielst, gehen alle automatisch mit.'}
                  </p>
                  <button
                    className="btn btn-primary"
                    style={{ width: '100%' }}
                    disabled={partyBusy}
                    onClick={() => void createParty(currentMedia)}
                  >
                    <Users size={17} /> {currentMedia && !isLobbyMedia(currentMedia) ? 'Runde für diesen Titel starten' : 'Warteraum starten'}
                  </button>
                </div>

                <div className="surface" style={{ padding: 16 }}>
                  <h3 style={{ margin: '0 0 8px' }}>Runde beitreten</h3>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void joinParty(joinCode);
                    }}
                    style={{ display: 'flex', gap: 8 }}
                  >
                    <input
                      className="input"
                      placeholder="6-stellig oder 4-stellige PIN"
                      value={joinCode}
                      onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                      style={{ letterSpacing: 2, fontWeight: 700 }}
                    />
                    <button className="btn btn-white" type="submit" disabled={partyBusy || joinCode.trim().length < 4}>
                      Rein
                    </button>
                  </form>
                </div>
              </div>
            ) : (
              <>
                {/* Active Room Header (Code, PIN, Share Link, Sub-tabs) */}
                <div style={{ padding: '12px 14px', borderBottom: '1px solid var(--border)', background: 'rgba(229,9,20,0.08)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                        {isLobbyMedia(party.media) ? 'Warteraum' : party.media.title}
                      </div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 }}>
                        <span style={{ fontSize: 20, fontWeight: 800, letterSpacing: 3 }}>{party.code}</span>
                        {party.pin && <span className="tag" style={{ background: '#fff', color: '#0d0f14' }}>PIN {party.pin}</span>}
                      </div>
                    </div>
                    <button className="btn btn-secondary btn-sm" onClick={copyShareLink}>
                      <Copy size={14} /> Link
                    </button>
                  </div>

                  {/* Sub-tabs: Runde | Abstimmung | Chat */}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 6 }}>
                    {[
                      { id: 'room', label: `Runde (${party.members.length})` },
                      { id: 'poll', label: partyPoll ? 'Abstimmung ●' : 'Abstimmung' },
                      { id: 'chat', label: `Chat (${partyMessages.length})` },
                    ].map((s) => (
                      <button
                        key={s.id}
                        className={`btn btn-sm ${partySubTab === s.id ? 'btn-white' : 'btn-secondary'}`}
                        onClick={() => setPartySubTab(s.id as 'room' | 'poll' | 'chat')}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Room Members & Controls */}
                {partySubTab === 'room' && (
                  <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
                    {!isLobbyMedia(party.media) && !inPlayer && (
                      <button className="btn btn-primary" onClick={() => { partyFollowMedia(party.media); onClose(); }}>
                        <Play size={16} fill="#fff" /> Mit der Runde gucken
                      </button>
                    )}

                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)' }}>
                      Mitglieder ({party.members.length}/{party.max_members})
                    </div>

                    {party.members.map((m) => {
                      const isH = m.id === party.host_member_id;
                      const isMe = m.id === party.member_id;
                      const pres = party.presence[m.id];
                      const statusMap: Record<string, string> = {
                        ready: 'Bereit',
                        loading: 'Lädt…',
                        buffering: 'Puffert…',
                        browsing: 'Warteraum',
                        behind: 'Hinterher',
                      };
                      return (
                        <div
                          key={m.id}
                          className={settings.partyLook === 'cards' ? 'friend-cinema-card' : 'surface'}
                          style={{ padding: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: 0 }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <div
                              className="avatar-circle"
                              style={{
                                backgroundColor: m.avatar_color || '#E50914',
                                color: contrastTextColor(m.avatar_color),
                              }}
                            >
                              {m.avatar_url ? <img src={m.avatar_url} alt="" /> : m.display_name.slice(0, 1).toUpperCase()}
                            </div>
                            <div>
                              <div style={{ fontWeight: 700, fontSize: 14, display: 'flex', alignItems: 'center', gap: 5 }}>
                                {m.display_name}
                                {isMe && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>(Du)</span>}
                                {isH && <Crown size={14} color="#ffd166" />}
                              </div>
                              <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                                {statusMap[pres?.status || 'browsing'] || 'Verbunden'}
                              </div>
                            </div>
                          </div>
                          {host && !isMe && (
                            <button className="icon-btn" title="Entfernen" onClick={() => void removePartyMember(m.id)}>
                              <Trash2 size={14} color="var(--err)" />
                            </button>
                          )}
                        </div>
                      );
                    })}

                    {host && (
                      <div className="surface" style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10, marginTop: 4 }}>
                        <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13.5 }}>
                          <span>Nur ich steuere die Wiedergabe</span>
                          <input
                            type="checkbox"
                            checked={party.host_only}
                            onChange={(e) => void setPartyHostOnly(e.target.checked)}
                            style={{ width: 18, height: 18 }}
                          />
                        </label>
                        <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13.5 }}>
                          <span>Meinen Stream-Link teilen</span>
                          <input
                            type="checkbox"
                            checked={settings.sharePartyStream}
                            onChange={(e) => updateSettings({ sharePartyStream: e.target.checked })}
                            style={{ width: 18, height: 18 }}
                          />
                        </label>
                      </div>
                    )}

                    <div style={{ display: 'flex', gap: 8, marginTop: 'auto', paddingTop: 10 }}>
                      <button className="btn btn-secondary" style={{ flex: 1 }} onClick={() => void leaveParty()}>
                        <LogOut size={15} /> Verlassen
                      </button>
                      {host && (
                        <button className="btn btn-danger" style={{ flex: 1 }} onClick={() => void endParty()}>
                          Für alle beenden
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Poll (Abstimmung 2-6 Titel – PC 0.2.34 exact protocol!) */}
                {partySubTab === 'poll' && (
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {partyPoll ? (
                        <>
                          <div style={{ fontWeight: 700, fontSize: 15, display: 'flex', alignItems: 'center', gap: 6 }}>
                            <Vote size={17} color="var(--accent)" /> Was schauen wir?
                          </div>
                          {partyPoll.options.map((opt) => {
                            const key = partyMediaKey(opt.meta_type, opt.meta_id, opt.season, opt.episode);
                            const count = pollVoteCount(partyPoll, opt);
                            const totalVotes = Object.keys(partyPoll.votes || {}).length || 1;
                            const myVote = partyPoll.votes[party.member_id] === key;
                            return (
                              <button
                                key={key}
                                onClick={() => partyVote(key)}
                                className="surface"
                                style={{
                                  padding: 10,
                                  textAlign: 'left',
                                  borderColor: myVote ? 'var(--accent)' : undefined,
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 10,
                                }}
                              >
                                {opt.poster && (
                                  <img src={opt.poster} alt="" style={{ width: 42, height: 60, borderRadius: 6, objectFit: 'cover' }} />
                                )}
                                <div style={{ flex: 1, minWidth: 0 }}>
                                  <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 4 }}>{opt.title}</div>
                                  <div style={{ height: 6, borderRadius: 999, background: 'rgba(255,255,255,0.12)', overflow: 'hidden', marginBottom: 4 }}>
                                    <div style={{ height: '100%', width: `${(count / totalVotes) * 100}%`, background: 'var(--accent)' }} />
                                  </div>
                                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                                    {count} {count === 1 ? 'Stimme' : 'Stimmen'} {myVote ? '· Deine Wahl' : ''}
                                  </div>
                                </div>
                              </button>
                            );
                          })}
                        </>
                      ) : !pollCreatorOpen ? (
                        <div style={{ textAlign: 'center', padding: '24px 8px', color: 'var(--text-muted)' }}>
                          <Vote size={34} style={{ margin: '0 auto 10px', opacity: 0.6 }} />
                          <p style={{ margin: '0 0 14px', fontSize: 13.5 }}>
                            {host
                              ? 'Starte eine Abstimmung mit 2 bis 6 Titeln aus deiner Merkliste oder Suche.'
                              : 'Aktuell läuft keine Abstimmung. Der Gastgeber kann eine starten.'}
                          </p>
                          {host && (
                            <button
                              className="btn btn-primary"
                              onClick={() => {
                                setPollSelected([]);
                                setPollCreatorOpen(true);
                              }}
                            >
                              <Plus size={16} /> Abstimmung erstellen
                            </button>
                          )}
                        </div>
                      ) : (
                        <>
                          <div style={{ fontWeight: 700, fontSize: 14 }}>
                            Titel wählen ({pollSelected.length}/6, mind. 2)
                          </div>
                          <input
                            className="input"
                            placeholder="Titel suchen…"
                            value={pollSearch}
                            onChange={(e) => setPollSearch(e.target.value)}
                          />
                          {pollSelected.length > 0 && (
                            <div className="chip-row">
                              {pollSelected.map((p) => (
                                <button
                                  key={p.meta_id}
                                  className="chip active"
                                  onClick={() => setPollSelected((prev) => prev.filter((x) => x.meta_id !== p.meta_id))}
                                >
                                  {p.title} ×
                                </button>
                              ))}
                            </div>
                          )}
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            {(pollSearch.trim().length >= 2
                              ? pollHits.map((m) => ({
                                  type: m.type,
                                  meta_id: m.id,
                                  meta_type: m.type,
                                  title: m.title,
                                  poster: m.poster || null,
                                  background: m.backdrop || null,
                                }))
                              : library.slice(0, 15).map((l) => ({
                                  type: l.content_type === 'movie' ? 'movie' : 'series',
                                  meta_id: l.content_id,
                                  meta_type: l.content_type === 'movie' ? 'movie' : 'series',
                                  title: l.name,
                                  poster: l.poster || null,
                                  background: l.background || null,
                                }))
                            ).map((cand) => {
                              const picked = pollSelected.some((x) => x.meta_id === cand.meta_id);
                              return (
                                <button
                                  key={cand.meta_id}
                                  className="surface"
                                  style={{
                                    padding: '8px 10px',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'space-between',
                                    borderColor: picked ? 'var(--accent)' : undefined,
                                  }}
                                  onClick={() => {
                                    if (picked) {
                                      setPollSelected((prev) => prev.filter((x) => x.meta_id !== cand.meta_id));
                                    } else if (pollSelected.length < 6) {
                                      setPollSelected((prev) => [...prev, cand]);
                                    }
                                  }}
                                >
                                  <span style={{ fontSize: 13.5, fontWeight: 600 }}>{cand.title}</span>
                                  {picked ? <Check size={15} color="var(--accent)" /> : <Plus size={15} />}
                                </button>
                              );
                            })}
                          </div>
                        </>
                      )}
                    </div>

                    {/* Pinned bottom action buttons so they are NEVER cut off even with 6 titles (PC 0.2.33 fix!) */}
                    {host && partyPoll && (
                      <div style={{ padding: 12, borderTop: '1px solid var(--border)', display: 'flex', gap: 8 }}>
                        <button
                          className="btn btn-primary"
                          style={{ flex: 1 }}
                          disabled={!pollLeaderMedia}
                          onClick={() => pollLeaderMedia && void startPollWinner(pollLeaderMedia)}
                        >
                          <Play size={15} fill="#fff" /> Sieger starten
                        </button>
                        <button className="btn btn-secondary" onClick={partyEndPoll}>Beenden</button>
                      </div>
                    )}
                    {host && !partyPoll && pollCreatorOpen && (
                      <div style={{ padding: 12, borderTop: '1px solid var(--border)', display: 'flex', gap: 8 }}>
                        <button className="btn btn-secondary" onClick={() => setPollCreatorOpen(false)}>Abbrechen</button>
                        <button
                          className="btn btn-primary"
                          style={{ flex: 1 }}
                          disabled={pollSelected.length < 2}
                          onClick={() => {
                            partyStartPoll(pollSelected);
                            setPollCreatorOpen(false);
                          }}
                        >
                          Abstimmung starten
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* Party Live Chat */}
                {partySubTab === 'chat' && (
                  <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {partyMessages.length === 0 && (
                        <div style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 13, padding: 20 }}>
                          Noch keine Nachrichten im Raum-Chat.
                        </div>
                      )}
                      {partyMessages.map((msg) => (
                        <div
                          key={msg.id}
                          style={{
                            alignSelf: msg.mine ? 'flex-end' : 'flex-start',
                            maxWidth: '85%',
                            padding: '8px 12px',
                            borderRadius: 12,
                            background: msg.mine ? 'var(--accent)' : 'rgba(255,255,255,0.09)',
                          }}
                        >
                          {!msg.mine && <div style={{ fontSize: 11, fontWeight: 700, opacity: 0.8, marginBottom: 2 }}>{msg.name}</div>}
                          <div style={{ fontSize: 13.5, wordBreak: 'break-word' }}>{msg.body}</div>
                        </div>
                      ))}
                    </div>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!partyInput.trim()) return;
                        void partySendChat(partyInput);
                        setPartyInput('');
                      }}
                      style={{ padding: 10, borderTop: '1px solid var(--border)', display: 'flex', gap: 8 }}
                    >
                      <input
                        className="input"
                        placeholder="Nachricht an die Runde…"
                        value={partyInput}
                        onChange={(e) => setPartyInput(e.target.value)}
                      />
                      <button className="btn btn-primary" type="submit"><Send size={16} /></button>
                    </form>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* ===================== FRIENDS TAB (Profil 1) ===================== */}
        {tab === 'friends' && isMainProfile && (
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
            {selectedFriend ? (
              <>
                <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <button className="btn btn-ghost btn-sm" onClick={() => setSelectedFriend(null)}>← Zurück</button>
                  <strong>{selectedFriend.name}</strong>
                  <div style={{ display: 'inline-flex', background: 'rgba(255,255,255,0.07)', borderRadius: 8, padding: 2 }}>
                    <button
                      onClick={() => setFriendSubTab('chat')}
                      style={{
                        padding: '4px 10px',
                        borderRadius: 6,
                        fontSize: 12,
                        fontWeight: 700,
                        background: friendSubTab === 'chat' ? '#fff' : 'transparent',
                        color: friendSubTab === 'chat' ? '#0d0f14' : 'var(--text-muted)',
                      }}
                    >
                      Chat
                    </button>
                    <button
                      onClick={() => setFriendSubTab('together')}
                      style={{
                        padding: '4px 10px',
                        borderRadius: 6,
                        fontSize: 12,
                        fontWeight: 700,
                        background: friendSubTab === 'together' ? '#fff' : 'transparent',
                        color: friendSubTab === 'together' ? '#0d0f14' : 'var(--text-muted)',
                      }}
                    >
                      Gemeinsam
                    </button>
                  </div>
                </div>

                {friendSubTab === 'chat' ? (
                  <>
                    <div style={{ flex: 1, overflowY: 'auto', padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {(friendChats[selectedFriend.user_id] || []).map((m) => (
                        <div
                          key={m.id}
                          style={{
                            alignSelf: m.mine ? 'flex-end' : 'flex-start',
                            maxWidth: '86%',
                            padding: '8px 12px',
                            borderRadius: 12,
                            background: m.mine ? 'var(--accent)' : 'rgba(255,255,255,0.09)',
                          }}
                        >
                          {m.media && (
                            <div
                              onClick={() => openTitleFromPanel(m.media!.meta_type, m.media!.meta_id)}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 8,
                                marginBottom: m.body ? 6 : 0,
                                cursor: 'pointer',
                                padding: 6,
                                borderRadius: 8,
                                background: 'rgba(0,0,0,0.28)',
                              }}
                            >
                              {m.media.poster && (
                                <img src={m.media.poster} alt="" style={{ width: 34, height: 50, borderRadius: 5, objectFit: 'cover' }} />
                              )}
                              <div style={{ fontSize: 12.5, fontWeight: 700 }}>{m.media.title}</div>
                            </div>
                          )}
                          {m.body && <div style={{ fontSize: 13.5, wordBreak: 'break-word' }}>{m.body}</div>}
                        </div>
                      ))}
                    </div>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!friendMsgInput.trim()) return;
                        void sendFriendMessage(selectedFriend.user_id, friendMsgInput);
                        setFriendMsgInput('');
                      }}
                      style={{ padding: 10, borderTop: '1px solid var(--border)', display: 'flex', gap: 8 }}
                    >
                      <input
                        className="input"
                        placeholder={`Nachricht an ${selectedFriend.name}…`}
                        value={friendMsgInput}
                        onChange={(e) => setFriendMsgInput(e.target.value)}
                      />
                      <button className="btn btn-primary" type="submit"><Send size={16} /></button>
                    </form>
                  </>
                ) : (
                  <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div className="surface" style={{ padding: 12 }}>
                      <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>Gemeinsame Schauzeit</div>
                      <div style={{ fontSize: 22, fontWeight: 800, marginTop: 2 }}>
                        {togetherData?.together?.minutes
                          ? `${Math.floor(togetherData.together.minutes / 60)} Std. ${togetherData.together.minutes % 60} Min.`
                          : 'Noch keine gemeinsame Zeit'}
                      </div>
                    </div>

                    <div>
                      <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
                        Gemeinsame Merkliste ({togetherData?.shared?.length || 0})
                      </div>
                      {(togetherData?.shared || []).map((item) => (
                        <div
                          key={item.media.meta_id}
                          className="surface"
                          style={{ padding: 8, marginBottom: 6, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}
                        >
                          <div
                            style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', flex: 1 }}
                            onClick={() => openTitleFromPanel(item.media.meta_type, item.media.meta_id)}
                          >
                            {item.media.poster && <img src={item.media.poster} alt="" style={{ width: 32, height: 46, borderRadius: 5, objectFit: 'cover' }} />}
                            <span style={{ fontSize: 13.5, fontWeight: 600 }}>{item.media.title}</span>
                          </div>
                          <button
                            className="icon-btn"
                            onClick={async () => {
                              await api.friendsSharedRemove(selectedFriend.user_id, item.media.meta_id);
                              setTogetherData((prev) =>
                                prev ? { ...prev, shared: (prev.shared || []).filter((x) => x.media.meta_id !== item.media.meta_id) } : prev,
                              );
                            }}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      ))}
                    </div>

                    <div>
                      <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 8 }}>
                        Vorschläge für euch beide
                      </div>
                      {togetherData && !togetherData.for_both_ready && (
                        <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>Berechne passende Vorschläge…</div>
                      )}
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8 }}>
                        {(togetherData?.for_both || []).slice(0, 9).map((m) => (
                          <div
                            key={m.meta_id}
                            style={{ cursor: 'pointer' }}
                            onClick={() => openTitleFromPanel(m.meta_type, m.meta_id)}
                          >
                            <div className="card-poster">
                              {m.poster ? <img src={m.poster} alt="" /> : <div className="card-fallback">{m.title}</div>}
                            </div>
                            <div className="card-title">{m.title}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </>
            ) : (
              <div style={{ flex: 1, overflowY: 'auto', padding: 14, display: 'flex', flexDirection: 'column', gap: 12 }}>
                {/* Incoming Invites & Ask-Join */}
                {(friendsState?.invites || []).map((inv) => (
                  <div key={inv.id} className="surface" style={{ padding: 12, borderColor: 'rgba(229,9,20,0.5)' }}>
                    <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 4 }}>
                      {inv.kind === 'invite'
                        ? `${inv.from.name} lädt dich zur Watch Party ein`
                        : `${inv.from.name} möchte mitgucken`}
                    </div>
                    {inv.media?.title && <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>{inv.media.title}</div>}
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          if (inv.kind === 'invite' && inv.code) {
                            void api.friendsInviteDone(inv.id, false);
                            void joinParty(inv.code);
                          } else {
                            void acceptFriendAsk(inv.id, inv.from.user_id);
                          }
                        }}
                      >
                        {inv.kind === 'invite' ? 'Beitreten' : 'Ja, starten'}
                      </button>
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={async () => {
                          await api.friendsInviteDone(inv.id, true);
                          void refreshFriends();
                        }}
                      >
                        Ablehnen
                      </button>
                    </div>
                  </div>
                ))}

                {/* Incoming Friend Requests */}
                {(friendsState?.incoming || []).map((req) => (
                  <div key={req.user_id} className="surface" style={{ padding: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <span style={{ fontSize: 13.5, fontWeight: 600 }}>Anfrage: {req.name}</span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        className="btn btn-primary btn-sm"
                        onClick={async () => {
                          await api.friendsRespond(req.user_id, true);
                          void refreshFriends();
                        }}
                      >
                        Annehmen
                      </button>
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={async () => {
                          await api.friendsRespond(req.user_id, false);
                          void refreshFriends();
                        }}
                      >
                        Nein
                      </button>
                    </div>
                  </div>
                ))}

                {/* Friends List grouped into Online & Offline (Kinokarten or Minimalistisch) */}
                {(() => {
                  const allFriends = friendsState?.friends || [];
                  const onlineList = allFriends
                    .filter((f) => isFriendOnline(f))
                    .sort((a, b) => {
                      const wa = a.status === 'watching' || a.activity ? 0 : 1;
                      const wb = b.status === 'watching' || b.activity ? 0 : 1;
                      if (wa !== wb) return wa - wb;
                      return a.name.localeCompare(b.name, 'de');
                    });
                  const offlineList = allFriends
                    .filter((f) => !isFriendOnline(f))
                    .sort((a, b) => (b.last_seen_ms || 0) - (a.last_seen_ms || 0));

                  const renderFriendCard = (f: FriendEntry) => {
                    const online = isFriendOnline(f);
                    const act = f.activity;
                    const lastMedia = friendLastMedia(f);
                    const pct = act && act.duration_ms > 0 ? Math.round((act.position_ms / act.duration_ms) * 100) : 0;
                    const bg = act?.media.background || act?.media.poster || lastMedia?.background || lastMedia?.poster;
                    const showMenu = menuFriendId === f.user_id;

                    return (
                      <div
                        key={f.user_id}
                        className={settings.friendsLook === 'cards' ? 'friend-cinema-card' : 'surface'}
                        style={{ padding: 12, marginBottom: 0 }}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setMenuFriendId(showMenu ? null : f.user_id);
                        }}
                      >
                        {settings.friendsLook === 'cards' && bg && <img className="friend-cinema-bg" src={bg} alt="" />}
                        <div className="friend-cinema-inner">
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <div
                              style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0, flex: 1, cursor: 'pointer' }}
                              onClick={() => {
                                setSelectedFriend(f);
                                setFriendSubTab('chat');
                              }}
                            >
                              <div style={{ position: 'relative', flexShrink: 0 }}>
                                <div
                                  className="avatar-circle"
                                  style={{
                                    backgroundColor: f.avatar_color || '#1E88E5',
                                    color: contrastTextColor(f.avatar_color),
                                  }}
                                >
                                  {f.avatar_url ? <img src={f.avatar_url} alt="" /> : f.name.slice(0, 1).toUpperCase()}
                                </div>
                                <span
                                  style={{
                                    position: 'absolute',
                                    right: -1,
                                    bottom: -1,
                                    width: 11,
                                    height: 11,
                                    borderRadius: '50%',
                                    background: online ? 'var(--ok)' : '#1e2230',
                                    border: `2px solid ${online ? '#11131d' : '#7b8499'}`,
                                  }}
                                />
                              </div>
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: 700, fontSize: 14.5, display: 'flex', alignItems: 'center', gap: 6 }}>
                                  <span>{f.name}</span>
                                  {f.unread > 0 && <span className="tag" style={{ background: 'var(--accent)', color: '#fff' }}>{f.unread}</span>}
                                </div>
                                <div style={{ fontSize: 12, color: online ? '#c8f7dc' : 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                  {act
                                    ? `${act.paused ? 'Pausiert' : 'Schaut'}: ${fmtMediaShort(act.media)}`
                                    : online
                                      ? 'Online'
                                      : f.last_seen_ms
                                        ? `Zuletzt ${fmtRelative(f.last_seen_ms)}`
                                        : 'Offline'}
                                </div>
                                {act && f.party && f.party.length > 0 && (
                                  <div style={{ fontSize: 11.5, color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                    Mit {f.party.join(', ')}
                                  </div>
                                )}
                                {!act && lastMedia?.title && (
                                  <div style={{ fontSize: 12, color: 'var(--text-muted)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginTop: 1 }}>
                                    Zuletzt geguckt: {fmtMediaShort(lastMedia)}
                                  </div>
                                )}
                              </div>
                            </div>

                            <button className="icon-btn" onClick={() => setMenuFriendId(showMenu ? null : f.user_id)}>
                              <MoreVertical size={16} />
                            </button>
                          </div>

                          {act && pct > 0 && (
                            <div style={{ height: 4, borderRadius: 999, background: 'rgba(255,255,255,0.18)', marginTop: 8, overflow: 'hidden' }}>
                              <div style={{ height: '100%', width: `${pct}%`, background: 'var(--accent)' }} />
                            </div>
                          )}

                          {showMenu && (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--border)' }}>
                              <button className="btn btn-primary btn-sm" onClick={() => void inviteFriendToParty(f)}>
                                <Users size={13} /> Einladen
                              </button>
                              {act && f.can_ask !== false && (
                                <button className="btn btn-secondary btn-sm" onClick={() => void askFriendToJoin(f)}>
                                  <Play size={13} /> Mitgucken
                                </button>
                              )}
                              <button
                                className="btn btn-secondary btn-sm"
                                onClick={() => {
                                  setSelectedFriend(f);
                                  setFriendSubTab('chat');
                                  setMenuFriendId(null);
                                }}
                              >
                                <MessageSquare size={13} /> Chat
                              </button>
                              <button
                                className="btn btn-secondary btn-sm"
                                onClick={() => {
                                  setSelectedFriend(f);
                                  setFriendSubTab('together');
                                  setMenuFriendId(null);
                                }}
                              >
                                Gemeinsam
                              </button>
                              {(act?.media || lastMedia) && (
                                <button
                                  className="btn btn-secondary btn-sm"
                                  onClick={() => {
                                    const m = act?.media || lastMedia!;
                                    openTitleFromPanel(m.meta_type, m.meta_id);
                                  }}
                                >
                                  <Eye size={13} /> Titel öffnen
                                </button>
                              )}
                              <button
                                className="btn btn-danger btn-sm"
                                onClick={async () => {
                                  if (!window.confirm(`${f.name} aus der Freundesliste entfernen?`)) return;
                                  await api.friendsRemove(f.user_id);
                                  void refreshFriends();
                                  setMenuFriendId(null);
                                }}
                              >
                                Entfernen
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  };

                  return (
                    <>
                      {onlineList.length > 0 && (
                        <>
                          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', marginTop: 2 }}>
                            Online · {onlineList.length}
                          </div>
                          {onlineList.map(renderFriendCard)}
                        </>
                      )}
                      {offlineList.length > 0 && (
                        <>
                          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-muted)', marginTop: onlineList.length > 0 ? 6 : 2 }}>
                            Offline · {offlineList.length}
                          </div>
                          {offlineList.map(renderFriendCard)}
                        </>
                      )}
                    </>
                  );
                })()}

                {/* Add friend form */}
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!addFriendName.trim()) return;
                    const res: { ok?: boolean; friends?: boolean; error?: string } = await api.friendsRequest(addFriendName.trim()).catch(() => ({ error: 'failed' }));
                    if (res?.ok) {
                      notify(res.friends ? 'Ihr seid jetzt Freunde!' : 'Freundschaftsanfrage gesendet!', 'ok');
                      setAddFriendName('');
                      void refreshFriends();
                    } else {
                      const map: Record<string, string> = {
                        not_found: 'Benutzername nicht gefunden.',
                        already_friends: 'Ihr seid schon befreundet.',
                        self: 'Das bist du selbst.',
                      };
                      notify(map[String(res?.error)] || 'Anfrage fehlgeschlagen.', 'err');
                    }
                  }}
                  style={{ display: 'flex', gap: 8, marginTop: 4 }}
                >
                  <input
                    className="input"
                    placeholder="Freund hinzufügen (Benutzername)…"
                    value={addFriendName}
                    onChange={(e) => setAddFriendName(e.target.value)}
                  />
                  <button className="btn btn-secondary" type="submit"><UserPlus size={16} /></button>
                </form>

                {/* Visibility settings */}
                {friendsState?.me && (
                  <div className="surface" style={{ padding: 12, marginTop: 4 }}>
                    <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginBottom: 6 }}>Sichtbarkeit</div>
                    <div className="chip-row" style={{ marginBottom: 10 }}>
                      {[
                        { id: 'all', label: 'Alles zeigen' },
                        { id: 'online', label: 'Nur online' },
                        { id: 'hidden', label: 'Unsichtbar' },
                      ].map((v) => (
                        <button
                          key={v.id}
                          className={`chip ${friendsState.me.visibility === v.id ? 'active' : ''}`}
                          onClick={async () => {
                            await api.friendsSettings({ visibility: v.id as 'all' | 'online' | 'hidden' });
                            void refreshFriends();
                          }}
                        >
                          {v.label}
                        </button>
                      ))}
                    </div>
                    <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 13 }}>
                      <span>Merkliste mit Freunden teilen</span>
                      <input
                        type="checkbox"
                        checked={friendsState.me.share_library}
                        onChange={async (e) => {
                          await api.friendsSettings({ share_library: e.target.checked });
                          void refreshFriends();
                        }}
                        style={{ width: 18, height: 18 }}
                      />
                    </label>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
  );

  if (docked) return panelInner;
  return (
    <div className="drawer-backdrop" onClick={onClose}>
      {panelInner}
    </div>
  );
};
