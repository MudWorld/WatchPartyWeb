import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  KeyRound,
  LogOut,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Share,
  Smartphone,
  Square,
  Trash2,
  Tv,
  UserCheck,
  XCircle,
} from 'lucide-react';
import { useApp } from '../state/AppContext';
import { api } from '../core/api';
import { loadPluginManifests, PluginScraperMeta, testSinglePlugin } from '../core/pluginRunner';
import { SourceLanguageMode } from '../core/types';
import { isStandalonePwa } from '../core/storage';

export const SettingsPage: React.FC = () => {
  const {
    username,
    isAdmin,
    activeProfile,
    switchProfileScreen,
    logout,
    settings,
    updateSettings,
    addons,
    saveAddons,
    plugins,
    remoteDevices,
    sendRemoteCommand,
    notify,
    navigate,
    canInstallPwa,
    promptInstallPwa,
  } = useApp();

  // Addons
  const [newAddonUrl, setNewAddonUrl] = useState('');

  // Plugins status & live test
  const [scrapers, setScrapers] = useState<PluginScraperMeta[]>([]);
  const [serverStatus, setServerStatus] = useState<Record<string, { status: string; name?: string }>>({});
  const [testResults, setTestResults] = useState<Record<string, { busy?: boolean; ok?: boolean; count?: number; ms?: number }>>({});
  const [manifestVer, setManifestVer] = useState('');

  // TV Code approve
  const [tvCode, setTvCode] = useState('');
  const [tvBusy, setTvBusy] = useState(false);

  // Password change
  const [oldPw, setOldPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [pwBusy, setPwBusy] = useState(false);

  // Invite code (Admin)
  const [inviteCode, setInviteCode] = useState('');

  useEffect(() => {
    void loadPluginManifests(plugins).then((list) => {
      setScrapers(list.flatMap((m) => m.scrapers));
      if (list[0]?.version) setManifestVer(list[0].version);
    });
    void api.getPluginStatus().then((st) => setServerStatus(st.providers || {})).catch(() => {});
  }, [plugins]);

  const handleTestScraper = async (s: PluginScraperMeta) => {
    setTestResults((prev) => ({ ...prev, [s.id]: { busy: true } }));
    const res = await testSinglePlugin(s);
    setTestResults((prev) => ({ ...prev, [s.id]: { busy: false, ok: res.ok, count: res.count, ms: res.ms } }));
  };

  const approveTv = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = tvCode.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    if (clean.length !== 6) return;
    setTvBusy(true);
    try {
      const res = await api.tvLoginApprove(clean);
      notify(`Gerät „${res.device}“ angemeldet!`, 'ok');
      setTvCode('');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Code ungültig', 'err');
    } finally {
      setTvBusy(false);
    }
  };

  const submitPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setPwBusy(true);
    try {
      await api.changePassword(oldPw, newPw);
      setOldPw('');
      setNewPw('');
      notify('Passwort geändert!', 'ok');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Fehler beim Ändern', 'err');
    } finally {
      setPwBusy(false);
    }
  };

  const makeInvite = async () => {
    try {
      const code = await api.createInvite();
      setInviteCode(code);
      void navigator.clipboard?.writeText(code).catch(() => {});
      notify(`Einladungscode erstellt & kopiert: ${code}`, 'ok');
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Nicht erlaubt', 'err');
    }
  };

  const addAddon = async (e: React.FormEvent) => {
    e.preventDefault();
    const url = newAddonUrl.trim();
    if (!/^https?:\/\//i.test(url)) return;
    if (addons.some((a) => a.url === url)) return;
    await saveAddons([...addons, { url, name: url, enabled: true, sort_order: addons.length }]);
    setNewAddonUrl('');
    notify('Add-on hinzugefügt', 'ok');
  };

  return (
    <div className="page-wrap" style={{ maxWidth: 860, display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
        <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800 }}>Einstellungen</h1>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn btn-secondary btn-sm" onClick={() => navigate('/stats')}>Rückblick</button>
          <button className="btn btn-secondary btn-sm" onClick={switchProfileScreen}>Profil wechseln</button>
        </div>
      </div>

      {/* Safari & Chrome App-Installation */}
      <section className="surface" style={{ padding: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 8 }}>
          <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
            <Share size={18} color="var(--accent)" />
            {isStandalonePwa() ? 'Läuft als installierte App' : 'Als App installieren (Safari & Chrome)'}
          </h3>
          {canInstallPwa && !isStandalonePwa() && (
            <button className="btn btn-primary btn-sm" onClick={() => void promptInstallPwa()}>
              <Download size={15} /> Jetzt in Chrome installieren
            </button>
          )}
        </div>
        <p style={{ margin: 0, fontSize: 13.5, color: 'var(--text-muted)', lineHeight: 1.5 }}>
          {isStandalonePwa()
            ? 'Perfekt! WatchParty läuft im eigenen App-Fenster ohne Browser-Leiste. Deine Anmeldung bleibt dauerhaft gespeichert.'
            : 'Auf iPhone & iPad (Safari): Teilen → „Zum Home-Bildschirm“. Auf PC, Mac & Android (Chrome/Edge): oben rechts auf „App“ oder das Installieren-Symbol in der Adressleiste klicken.'}
        </p>
      </section>

      {/* Sprache & Quellen */}
      <section className="surface" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <h3 style={{ margin: 0 }}>Sprache & Quellen (nur Web-App)</h3>
        <div>
          <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 8 }}>Stream-Quellen & Titel-Sprache</div>
          <div className="chip-row">
            {[
              { id: 'de', label: 'Nur Deutsch' },
              { id: 'en', label: 'Nur Englisch' },
              { id: 'both', label: 'Deutsch & Englisch' },
            ].map((opt) => (
              <button
                key={opt.id}
                className={`chip ${settings.sourceLanguage === opt.id ? 'active' : ''}`}
                onClick={() => updateSettings({ sourceLanguage: opt.id as SourceLanguageMode })}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {[
          { key: 'autoPlaySmart', label: 'Lernende Quellenwahl („Automatisch“)', sub: 'Merkt sich bevorzugte Anbieter & MP4 pro Serie nach 20 s' },
          { key: 'silentFallback', label: 'Stiller Quellenwechsel bei Hängern', sub: 'Wechselt nach 12 s ohne Bild oder bei Fehler automatisch zur nächsten Quelle' },
          { key: 'skipIntroButton', label: 'Überspringen-Knopf anzeigen (Intro / Abspann / Anime)', sub: 'Nutzt IntroDB, AniSkip & Anime-Skip' },
          { key: 'autoSkipIntro', label: 'Intro automatisch überspringen', sub: 'Ohne Knopfdruck direkt weiterspringen' },
          { key: 'autoSkipRecap', label: 'Rückblick automatisch überspringen', sub: '' },
          { key: 'autoSkipOutro', label: 'Ende automatisch überspringen', sub: '' },
          { key: 'autoSkipCredits', label: 'Abspann automatisch überspringen', sub: '' },
          { key: 'showFillerBadges', label: 'Anime-Filler-Abzeichen anzeigen', sub: 'Markiert Filler- und Rückblick-Folgen' },
          { key: 'skipFillerEpisodes', label: 'Filler bei Zufälliger Folge überspringen', sub: '' },
          { key: 'autoSubtitles', label: 'Untertitel automatisch nach Sprache wählen', sub: '' },
          { key: 'nightMode', label: 'Nachtmodus (Lautstärke-Ausgleich)', sub: 'Dämpft laute Effekte, macht Stimmen deutlicher' },
        ].map((item) => (
          <label
            key={item.key}
            style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, cursor: 'pointer' }}
          >
            <div>
              <div style={{ fontWeight: 600, fontSize: 14 }}>{item.label}</div>
              {item.sub && <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{item.sub}</div>}
            </div>
            <input
              type="checkbox"
              checked={Boolean(settings[item.key as keyof typeof settings])}
              onChange={(e) => updateSettings({ [item.key]: e.target.checked })}
              style={{ width: 20, height: 20, flexShrink: 0 }}
            />
          </label>
        ))}
      </section>

      {/* Remote Control for Online PC / TV */}
      {remoteDevices.length > 0 && (
        <section id="remote" className="surface" style={{ padding: 16 }}>
          <h3 style={{ margin: '0 0 12px', display: 'flex', alignItems: 'center', gap: 8 }}>
            <Smartphone size={18} color="var(--ok)" /> Fernbedienung (aktive Geräte)
          </h3>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {remoteDevices.map((dev) => (
              <div
                key={dev.device_id}
                style={{
                  padding: 12,
                  borderRadius: 12,
                  background: 'rgba(255,255,255,0.04)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  flexWrap: 'wrap',
                }}
              >
                <div>
                  <div style={{ fontWeight: 700 }}>{dev.name || dev.platform}</div>
                  <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
                    {dev.playing ? `Läuft: ${dev.playing.title}` : 'Bereit zum Abspielen'}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button className="btn btn-secondary btn-sm" onClick={() => sendRemoteCommand(dev.device_id, 'seek_by', -10_000)}>
                    -10 s
                  </button>
                  <button className="btn btn-primary btn-sm" onClick={() => sendRemoteCommand(dev.device_id, 'play_pause')}>
                    {dev.playing?.paused ? <Play size={15} /> : <Pause size={15} />}
                  </button>
                  <button className="btn btn-secondary btn-sm" onClick={() => sendRemoteCommand(dev.device_id, 'seek_by', 10_000)}>
                    +10 s
                  </button>
                  <button className="btn btn-danger btn-sm" onClick={() => sendRemoteCommand(dev.device_id, 'stop')}>
                    <Square size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* German Providers Status & Live Diagnostics */}
      <section className="surface" style={{ padding: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 12, flexWrap: 'wrap' }}>
          <div>
            <h3 style={{ margin: 0 }}>Deutsche Quellen (Plugins {manifestVer || ''})</h3>
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
              {scrapers.length} aktive Anbieter · werden automatisch alle 30 Min. aktualisiert
            </div>
          </div>
          <button
            className="btn btn-secondary btn-sm"
            onClick={async () => {
              const list = await loadPluginManifests(plugins, true);
              setScrapers(list.flatMap((m) => m.scrapers));
              notify('Plugins neu geladen', 'ok');
            }}
          >
            <RefreshCw size={14} /> Auffrischen
          </button>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 8 }}>
          {scrapers.map((s) => {
            const srv = serverStatus[s.id]?.status;
            const tr = testResults[s.id];
            return (
              <div
                key={s.id}
                style={{
                  padding: '8px 10px',
                  borderRadius: 10,
                  background: 'rgba(255,255,255,0.04)',
                  border: '1px solid var(--border)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 13, display: 'flex', alignItems: 'center', gap: 5 }}>
                    {srv === 'ok' ? (
                      <CheckCircle2 size={13} color="var(--ok)" />
                    ) : srv === 'down' ? (
                      <XCircle size={13} color="var(--err)" />
                    ) : null}
                    <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{s.name}</span>
                  </div>
                  {tr && !tr.busy && (
                    <div style={{ fontSize: 11, color: tr.ok ? 'var(--ok)' : 'var(--err)' }}>
                      {tr.ok ? `${tr.count} Links (${tr.ms} ms)` : `0 Links (${tr.ms} ms)`}
                    </div>
                  )}
                </div>
                {s.testCase && (
                  <button className="btn btn-secondary btn-sm" disabled={tr?.busy} onClick={() => void handleTestScraper(s)}>
                    {tr?.busy ? '…' : 'Test'}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </section>

      {/* Add-ons */}
      <section className="surface" style={{ padding: 16 }}>
        <h3 style={{ margin: '0 0 10px' }}>Add-ons ({addons.length})</h3>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 12 }}>
          {addons.map((a) => (
            <div
              key={a.url}
              style={{
                padding: '8px 12px',
                borderRadius: 10,
                background: 'rgba(255,255,255,0.04)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>{a.name || a.url}</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-muted)', wordBreak: 'break-all' }}>{a.url}</div>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="checkbox"
                  checked={a.enabled}
                  onChange={(e) =>
                    void saveAddons(addons.map((x) => (x.url === a.url ? { ...x, enabled: e.target.checked } : x)))
                  }
                  style={{ width: 18, height: 18 }}
                />
                <button
                  className="icon-btn"
                  onClick={() => void saveAddons(addons.filter((x) => x.url !== a.url))}
                >
                  <Trash2 size={14} color="var(--err)" />
                </button>
              </div>
            </div>
          ))}
        </div>
        <form onSubmit={addAddon} style={{ display: 'flex', gap: 8 }}>
          <input
            className="input"
            placeholder="https://…/manifest.json"
            value={newAddonUrl}
            onChange={(e) => setNewAddonUrl(e.target.value)}
          />
          <button className="btn btn-secondary" type="submit"><Plus size={16} /> Hinzufügen</button>
        </form>
      </section>

      {/* TV Code Login Approve */}
      <section className="surface" style={{ padding: 16 }}>
        <h3 style={{ margin: '0 0 8px', display: 'flex', alignItems: 'center', gap: 8 }}>
          <Tv size={18} /> Fernseher per Code anmelden
        </h3>
        <form onSubmit={approveTv} style={{ display: 'flex', gap: 8 }}>
          <input
            className="input"
            placeholder="6-stelliger TV-Code"
            value={tvCode}
            onChange={(e) => setTvCode(e.target.value.toUpperCase())}
            style={{ maxWidth: 220, letterSpacing: 2, fontWeight: 700 }}
          />
          <button className="btn btn-primary" type="submit" disabled={tvBusy || tvCode.replace(/[^A-Z0-9]/g, '').length !== 6}>
            <UserCheck size={16} /> Freigeben
          </button>
        </form>
      </section>

      {/* Account, Password & Admin Invite */}
      <section className="surface" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <h3 style={{ margin: 0 }}>Konto: {username} (Profil: {activeProfile?.name})</h3>

        {isAdmin && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button className="btn btn-secondary btn-sm" onClick={() => void makeInvite()}>
              <Plus size={15} /> Einladungscode erstellen
            </button>
            {inviteCode && (
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  void navigator.clipboard?.writeText(inviteCode);
                  notify('Kopiert!', 'ok');
                }}
                style={{ fontFamily: 'monospace', fontSize: 14, color: 'var(--ok)' }}
              >
                <Copy size={14} /> {inviteCode}
              </button>
            )}
          </div>
        )}

        <form onSubmit={submitPassword} style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          <input
            className="input"
            style={{ flex: 1, minWidth: 160 }}
            type="password"
            placeholder="Aktuelles Passwort"
            value={oldPw}
            onChange={(e) => setOldPw(e.target.value)}
            required
          />
          <input
            className="input"
            style={{ flex: 1, minWidth: 160 }}
            type="password"
            placeholder="Neues Passwort (mind. 8 Zeichen)"
            value={newPw}
            onChange={(e) => setNewPw(e.target.value)}
            minLength={8}
            required
          />
          <button className="btn btn-secondary" type="submit" disabled={pwBusy}>
            <KeyRound size={15} /> Passwort ändern
          </button>
        </form>

        <div>
          <button className="btn btn-danger" onClick={() => void logout()}>
            <LogOut size={16} /> Abmelden
          </button>
        </div>
      </section>
    </div>
  );
};
