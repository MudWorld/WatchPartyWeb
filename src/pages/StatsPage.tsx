import React, { useEffect, useState } from 'react';
import { BarChart3, ExternalLink, Trash2 } from 'lucide-react';
import { api } from '../core/api';
import { useApp } from '../state/AppContext';

interface StatsProfileRow {
  profile: number;
  name?: string;
  minutes: number;
  titles?: Array<{ content_id: string; title?: string; minutes: number }>;
}

interface StatsResponse {
  enabled?: boolean;
  period?: string;
  periods?: string[];
  profiles?: StatsProfileRow[];
}

export const StatsPage: React.FC = () => {
  const { activeProfile, notify } = useApp();
  const [period, setPeriod] = useState('');
  const [data, setData] = useState<StatsResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const load = async (p = period) => {
    setLoading(true);
    try {
      const res = (await api.getStats(p)) as StatsResponse;
      setData(res);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(period);
  }, [period]);

  const profStat =
    data?.profiles?.find((p) => p.profile === activeProfile?.profile_index) || data?.profiles?.[0];

  return (
    <div className="page-wrap" style={{ maxWidth: 820 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 18 }}>
        <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 10 }}>
          <BarChart3 size={24} color="var(--accent)" /> Rückblick & Schauzeit
        </h1>
        <a
          className="btn btn-secondary btn-sm"
          href="/rueckblick"
          target="_blank"
          rel="noopener noreferrer"
        >
          <ExternalLink size={15} /> Kompletter Rückblick & Empfehlungen
        </a>
      </div>

      {loading && (
        <div style={{ display: 'flex', justifyContent: 'center', padding: 48 }}>
          <div className="spinner" />
        </div>
      )}

      {!loading && !data && (
        <div className="surface" style={{ padding: 20, color: 'var(--text-muted)' }}>
          Statistik ist derzeit auf dem Server nicht verfügbar.
        </div>
      )}

      {!loading && data && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="surface" style={{ padding: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontWeight: 700 }}>Schauzeit zählen</div>
              <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                Nur für dein eigenes Konto sichtbar – jederzeit abschaltbar oder löschbar.
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                className={`btn btn-sm ${data.enabled ? 'btn-primary' : 'btn-secondary'}`}
                onClick={async () => {
                  await api.setStatsEnabled(!data.enabled);
                  notify(data.enabled ? 'Schauzeit-Zählung pausiert' : 'Schauzeit-Zählung aktiviert', 'ok');
                  void load(period);
                }}
              >
                {data.enabled ? 'Aktiv' : 'Aus'}
              </button>
              <button
                className="btn btn-danger btn-sm"
                onClick={async () => {
                  if (!window.confirm('Gesamte gespeicherte Schauzeit wirklich löschen?')) return;
                  await api.deleteStats();
                  notify('Schauzeit gelöscht');
                  void load(period);
                }}
              >
                <Trash2 size={14} /> Löschen
              </button>
            </div>
          </div>

          {data.periods && data.periods.length > 0 && (
            <div className="chip-row">
              {data.periods.map((p) => (
                <button
                  key={p}
                  className={`chip ${(period || data.period) === p ? 'active' : ''}`}
                  onClick={() => setPeriod(p)}
                >
                  {p}
                </button>
              ))}
            </div>
          )}

          {profStat && (
            <div className="surface" style={{ padding: 20 }}>
              <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                Profil {activeProfile?.name || profStat.profile} · {period || data.period || 'Aktuell'}
              </div>
              <div style={{ fontSize: 36, fontWeight: 800, margin: '6px 0 14px' }}>
                {Math.floor((profStat.minutes || 0) / 60)} Std. {(profStat.minutes || 0) % 60} Min.
              </div>

              {profStat.titles && profStat.titles.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-muted)' }}>Meistgesehen</div>
                  {profStat.titles.slice(0, 10).map((t, i) => (
                    <div
                      key={`${t.content_id}-${i}`}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        padding: '8px 10px',
                        borderRadius: 10,
                        background: 'rgba(255,255,255,0.04)',
                      }}
                    >
                      <span style={{ fontWeight: 600 }}>{t.title || t.content_id}</span>
                      <span style={{ color: 'var(--text-muted)', fontSize: 13 }}>{t.minutes} Min.</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
