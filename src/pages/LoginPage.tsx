import React, { useState } from 'react';
import { Download, LogIn, Share, UserPlus } from 'lucide-react';
import { useApp } from '../state/AppContext';
import { isIosSafari, isStandalonePwa } from '../core/storage';

export const LoginPage: React.FC = () => {
  const { login, register, canInstallPwa, promptInstallPwa } = useApp();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [invite, setInvite] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const showSafariHint = isIosSafari() && !isStandalonePwa();

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (mode === 'login') {
        await login(username, password);
      } else {
        await register(username, password, invite);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Anmeldung fehlgeschlagen.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="center-screen">
      <div className="auth-card">
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', marginBottom: 22 }}>
          <img
            src="/web/icons/icon-192.png"
            alt="WatchParty"
            style={{ width: 64, height: 64, borderRadius: 16, marginBottom: 10 }}
          />
          <h1 style={{ margin: 0, fontSize: 26, fontWeight: 800 }}>WatchParty</h1>
          <p style={{ margin: '6px 0 0', fontSize: 13.5, color: 'var(--text-muted)', textAlign: 'center' }}>
            {mode === 'login' ? 'Mit deinem WatchParty-Konto anmelden' : 'Neues Konto mit Einladungscode anlegen'}
          </p>
        </div>

        <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div>
            <label style={{ display: 'block', fontSize: 13, color: 'var(--text-muted)', marginBottom: 5 }}>
              Benutzername
            </label>
            <input
              className="input"
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="z. B. Jordan"
              required
            />
          </div>

          <div>
            <label style={{ display: 'block', fontSize: 13, color: 'var(--text-muted)', marginBottom: 5 }}>
              Passwort
            </label>
            <input
              className="input"
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
              required
            />
          </div>

          {mode === 'register' && (
            <div>
              <label style={{ display: 'block', fontSize: 13, color: 'var(--text-muted)', marginBottom: 5 }}>
                Einladungscode
              </label>
              <input
                className="input"
                type="text"
                autoCapitalize="characters"
                value={invite}
                onChange={(e) => setInvite(e.target.value)}
                placeholder="XXXXXX-XXXXXX-XXXXXX"
                required
              />
            </div>
          )}

          {error && (
            <div style={{ padding: '10px 12px', borderRadius: 10, background: 'rgba(255,93,108,0.14)', color: '#ff9ca6', fontSize: 13 }}>
              {error}
            </div>
          )}

          <button className="btn btn-primary" type="submit" disabled={busy} style={{ marginTop: 6 }}>
            {mode === 'login' ? <LogIn size={17} /> : <UserPlus size={17} />}
            {busy ? 'Bitte warten…' : mode === 'login' ? 'Anmelden' : 'Konto erstellen'}
          </button>
        </form>

        <div style={{ marginTop: 16, textAlign: 'center' }}>
          <button
            className="btn btn-ghost"
            onClick={() => {
              setMode(mode === 'login' ? 'register' : 'login');
              setError('');
            }}
          >
            {mode === 'login' ? 'Mit Einladungscode registrieren' : 'Zurück zur Anmeldung'}
          </button>
        </div>

        {canInstallPwa && (
          <button
            className="btn btn-secondary"
            style={{ width: '100%', marginTop: 14 }}
            onClick={() => void promptInstallPwa()}
          >
            <Download size={16} /> WatchParty als App installieren (Chrome)
          </button>
        )}

        {showSafariHint && (
          <div
            style={{
              marginTop: 18,
              padding: '12px 14px',
              borderRadius: 12,
              background: 'rgba(255,255,255,0.05)',
              border: '1px solid var(--border)',
              fontSize: 12.5,
              color: 'var(--text-muted)',
              lineHeight: 1.45,
            }}
          >
            <strong style={{ color: '#fff', display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
              <Share size={14} /> Tipp für iPhone & iPad
            </strong>
            Tippe in Safari auf <b>Teilen</b> → <b>Zum Home-Bildschirm</b>. Dann startet WatchParty wie eine echte App im Vollbild ohne Adressleiste!
          </div>
        )}
      </div>
    </div>
  );
};
