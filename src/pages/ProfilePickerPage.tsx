import React, { useEffect, useState } from 'react';
import { Camera, Lock, LogOut, Pencil, Plus, Trash2, X } from 'lucide-react';
import { api } from '../core/api';
import { avatarCatalogUrl, contrastTextColor, resolveProfileAvatarUrl } from '../core/avatars';
import { Profile } from '../core/types';
import { useApp } from '../state/AppContext';
import { AvatarCropModal } from '../components/AvatarCropModal';

const COLORS = ['#E50914', '#1E88E5', '#43A047', '#FB8C00', '#8E24AA', '#00ACC1', '#F4511E', '#3949AB'];

export const ProfilePickerPage: React.FC = () => {
  const { profiles, avatarCatalog, selectProfile, refreshProfiles, logout, notify, username } = useApp();
  const [manage, setManage] = useState(false);
  const [pinTarget, setPinTarget] = useState<Profile | null>(null);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');

  const [editProfile, setEditProfile] = useState<Partial<Profile> | null>(null);
  const [catalog, setCatalog] = useState(avatarCatalog);
  const [cropOpen, setCropOpen] = useState(false);
  const [newPin, setNewPin] = useState('');
  const [curPin, setCurPin] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (avatarCatalog.length) {
      setCatalog(avatarCatalog);
      return;
    }
    void api.getAvatarCatalog().then((c) => setCatalog(Array.isArray(c) ? c : [])).catch(() => {});
  }, [avatarCatalog]);

  const openProfile = async (p: Profile) => {
    if (manage) {
      setEditProfile({ ...p });
      setNewPin('');
      setCurPin('');
      return;
    }
    if (p.pin_enabled) {
      setPinTarget(p);
      setPinInput('');
      setPinError('');
      return;
    }
    await selectProfile(p);
  };

  const verifyPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pinTarget) return;
    setPinError('');
    try {
      const res = await api.verifyProfilePin(pinTarget.profile_index, pinInput.trim());
      const first = res?.[0];
      if (first?.unlocked) {
        const target = pinTarget;
        setPinTarget(null);
        await selectProfile(target);
      } else if (first?.retry_after_seconds) {
        setPinError(`Zu viele Versuche. Bitte ${first.retry_after_seconds} s warten.`);
      } else {
        setPinError('PIN stimmt nicht.');
      }
    } catch {
      setPinError('PIN-Prüfung fehlgeschlagen.');
    }
  };

  const startCreate = () => {
    const used = new Set(profiles.map((p) => p.profile_index));
    let nextIdx = 1;
    while (used.has(nextIdx) && nextIdx <= 6) nextIdx++;
    if (nextIdx > 6) return;
    setEditProfile({
      profile_index: nextIdx,
      name: `Profil ${nextIdx}`,
      avatar_color_hex: COLORS[(nextIdx - 1) % COLORS.length],
      uses_primary_addons: true,
      uses_primary_plugins: true,
      avatar_url: null,
    });
  };

  const saveEdit = async () => {
    if (!editProfile || !editProfile.profile_index) return;
    setSaving(true);
    try {
      const merged = [
        ...profiles.filter((p) => p.profile_index !== editProfile.profile_index),
        {
          profile_index: editProfile.profile_index,
          name: (editProfile.name || `Profil ${editProfile.profile_index}`).trim(),
          avatar_color_hex: editProfile.avatar_color_hex || '#E50914',
          uses_primary_addons: editProfile.profile_index === 1 ? false : Boolean(editProfile.uses_primary_addons),
          uses_primary_plugins: editProfile.profile_index === 1 ? false : Boolean(editProfile.uses_primary_plugins),
          avatar_url: editProfile.avatar_url ?? null,
          avatar_id: editProfile.avatar_url ? null : editProfile.avatar_id ?? null,
        },
      ];
      await api.pushProfiles(merged);

      if (newPin && /^\d{4}$/.test(newPin)) {
        await api.setProfilePin(editProfile.profile_index, newPin, curPin || undefined);
      }
      await refreshProfiles();
      setEditProfile(null);
      notify('Profil gespeichert', 'ok');
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Speichern fehlgeschlagen', 'err');
    } finally {
      setSaving(false);
    }
  };

  const removePin = async () => {
    if (!editProfile?.profile_index) return;
    try {
      await api.clearProfilePin(editProfile.profile_index, curPin || undefined);
      await refreshProfiles();
      setEditProfile((p) => (p ? { ...p, pin_enabled: false } : p));
      notify('PIN entfernt', 'ok');
    } catch (e) {
      notify(e instanceof Error ? e.message : 'PIN konnte nicht entfernt werden', 'err');
    }
  };

  const deleteProfile = async () => {
    if (!editProfile?.profile_index || editProfile.profile_index === 1) return;
    if (!window.confirm(`Profil „${editProfile.name}“ wirklich löschen?`)) return;
    await api.deleteProfileData(editProfile.profile_index).catch(() => {});
    await refreshProfiles();
    setEditProfile(null);
    notify('Profil gelöscht');
  };

  return (
    <div className="center-screen">
      <img src="/web/icons/icon-192.png" alt="WatchParty" style={{ width: 52, height: 52, borderRadius: 14, marginBottom: 10 }} />
      <h1 style={{ margin: '0 0 6px', fontSize: 28, fontWeight: 800 }}>Wer schaut gerade?</h1>
      <p style={{ margin: 0, color: 'var(--text-muted)', fontSize: 14 }}>Konto: {username}</p>

      <div className="profiles-grid">
        {profiles.map((p) => {
          const imgUrl = p.resolved_avatar_url || resolveProfileAvatarUrl(p, catalog);
          return (
          <div key={p.profile_index} className="profile-tile" onClick={() => void openProfile(p)}>
            <div
              className="profile-tile-avatar"
              style={{
                backgroundColor: p.avatar_color_hex || '#E50914',
                color: contrastTextColor(p.avatar_color_hex),
              }}
            >
              {imgUrl ? <img src={imgUrl} alt={p.name} /> : (p.name || 'P').slice(0, 1).toUpperCase()}
              {manage && (
                <div
                  style={{
                    position: 'absolute',
                    inset: 0,
                    background: 'rgba(0,0,0,0.52)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#fff',
                  }}
                >
                  <Pencil size={26} />
                </div>
              )}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, fontWeight: 600, fontSize: 15 }}>
              <span>{p.name || `Profil ${p.profile_index}`}</span>
              {p.pin_enabled && <Lock size={13} color="var(--text-muted)" />}
            </div>
          </div>
          );
        })}

        {profiles.length < 6 && (
          <div className="profile-tile" onClick={startCreate}>
            <div className="profile-tile-avatar" style={{ background: 'rgba(255,255,255,0.06)', borderStyle: 'dashed' }}>
              <Plus size={34} color="var(--text-muted)" />
            </div>
            <div style={{ fontWeight: 600, fontSize: 14, color: 'var(--text-muted)' }}>Neues Profil</div>
          </div>
        )}
      </div>

      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', justifyContent: 'center' }}>
        <button className="btn btn-secondary" onClick={() => setManage(!manage)}>
          <Pencil size={15} /> {manage ? 'Fertig' : 'Profile verwalten'}
        </button>
        <button className="btn btn-ghost" onClick={() => void logout()}>
          <LogOut size={15} /> Abmelden
        </button>
      </div>

      {/* PIN Modal */}
      {pinTarget && (
        <div className="modal-backdrop" onClick={() => setPinTarget(null)}>
          <div className="modal-box" style={{ maxWidth: 360 }} onClick={(e) => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>PIN für {pinTarget.name}</h3>
            <form onSubmit={verifyPin} style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <input
                className="input"
                type="password"
                inputMode="numeric"
                maxLength={4}
                value={pinInput}
                onChange={(e) => setPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="4-stellige PIN"
                autoFocus
                style={{ fontSize: 22, letterSpacing: 10, textAlign: 'center' }}
              />
              {pinError && <div style={{ color: 'var(--err)', fontSize: 13 }}>{pinError}</div>}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" className="btn btn-secondary" onClick={() => setPinTarget(null)}>Abbrechen</button>
                <button type="submit" className="btn btn-primary" disabled={pinInput.length !== 4}>Entsperren</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Profile Modal */}
      {editProfile && (
        <div className="modal-backdrop" onClick={() => setEditProfile(null)}>
          <div className="modal-box" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <h3 style={{ margin: 0 }}>Profil bearbeiten</h3>
              <button className="icon-btn" onClick={() => setEditProfile(null)}><X size={18} /></button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 16, marginBottom: 16 }}>
              <div
                className="profile-tile-avatar"
                style={{
                  width: 78,
                  height: 78,
                  backgroundColor: editProfile.avatar_color_hex || '#E50914',
                  color: contrastTextColor(editProfile.avatar_color_hex),
                }}
              >
                {(() => {
                  const previewUrl = editProfile.resolved_avatar_url || resolveProfileAvatarUrl(editProfile, catalog);
                  return previewUrl ? (
                    <img src={previewUrl} alt="" />
                  ) : (
                    (editProfile.name || 'P').slice(0, 1).toUpperCase()
                  );
                })()}
              </div>
              <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <input
                  className="input"
                  value={editProfile.name || ''}
                  onChange={(e) => setEditProfile({ ...editProfile, name: e.target.value })}
                  placeholder="Profilname"
                />
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button className="btn btn-secondary btn-sm" onClick={() => setCropOpen(true)}>
                    <Camera size={14} /> Eigenes Bild hochladen
                  </button>
                  {(editProfile.avatar_url || editProfile.avatar_id || editProfile.resolved_avatar_url) && (
                    <button
                      className="btn btn-ghost btn-sm"
                      onClick={() =>
                        setEditProfile({ ...editProfile, avatar_url: null, avatar_id: null, resolved_avatar_url: null })
                      }
                    >
                      Bild entfernen
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div style={{ marginBottom: 14 }}>
              <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 8 }}>Farbe</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {COLORS.map((c) => (
                  <button
                    key={c}
                    onClick={() => setEditProfile({ ...editProfile, avatar_color_hex: c })}
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: '50%',
                      background: c,
                      border: editProfile.avatar_color_hex === c ? '3px solid #fff' : '2px solid transparent',
                    }}
                  />
                ))}
              </div>
            </div>

            {catalog.length > 0 && (
              <div style={{ marginBottom: 14 }}>
                <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 8 }}>Avatare</div>
                <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 6 }}>
                  {catalog.map((av) => {
                    const url = avatarCatalogUrl(av);
                    if (!url) return null;
                    const selected = editProfile.avatar_id === av.id && !editProfile.avatar_url;
                    return (
                      <button
                        key={av.id || url}
                        title={av.display_name || av.name || av.id}
                        onClick={() =>
                          setEditProfile({
                            ...editProfile,
                            avatar_url: null,
                            avatar_id: av.id,
                            resolved_avatar_url: url,
                            avatar_color_hex: av.bg_color || editProfile.avatar_color_hex || '#1E88E5',
                          })
                        }
                        style={{
                          width: 52,
                          height: 52,
                          borderRadius: 12,
                          overflow: 'hidden',
                          flexShrink: 0,
                          background: av.bg_color || '#1c2030',
                          border: selected ? '2.5px solid var(--accent)' : '1px solid var(--border)',
                        }}
                      >
                        <img src={url} alt={av.display_name || ''} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="surface" style={{ padding: 12, marginBottom: 14 }}>
              <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                Profil-PIN {editProfile.pin_enabled ? '(aktiv)' : '(aus)'}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {editProfile.pin_enabled && (
                  <input
                    className="input"
                    style={{ flex: 1, minWidth: 120 }}
                    type="password"
                    inputMode="numeric"
                    maxLength={4}
                    placeholder="Aktuelle PIN"
                    value={curPin}
                    onChange={(e) => setCurPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  />
                )}
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 120 }}
                  type="password"
                  inputMode="numeric"
                  maxLength={4}
                  placeholder="Neue 4-stellige PIN"
                  value={newPin}
                  onChange={(e) => setNewPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                />
                {editProfile.pin_enabled && (
                  <button className="btn btn-danger btn-sm" onClick={() => void removePin()}>
                    PIN löschen
                  </button>
                )}
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
              {editProfile.profile_index !== 1 ? (
                <button className="btn btn-danger btn-sm" onClick={() => void deleteProfile()}>
                  <Trash2 size={14} /> Löschen
                </button>
              ) : (
                <span />
              )}
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="btn btn-secondary" onClick={() => setEditProfile(null)}>Abbrechen</button>
                <button className="btn btn-primary" disabled={saving} onClick={() => void saveEdit()}>
                  {saving ? 'Speichert…' : 'Speichern'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {cropOpen && editProfile?.profile_index && (
        <AvatarCropModal
          profileIndex={editProfile.profile_index}
          onUploaded={(url) => {
            setEditProfile((prev) => (prev ? { ...prev, avatar_url: url, resolved_avatar_url: url, avatar_id: null } : prev));
            setCropOpen(false);
          }}
          onClose={() => setCropOpen(false)}
        />
      )}
    </div>
  );
};
