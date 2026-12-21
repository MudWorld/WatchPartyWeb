import React from 'react';
import {
  Bookmark,
  BarChart3,
  Download,
  Home,
  Search,
  Settings,
  Users,
  Smartphone,
} from 'lucide-react';
import { useApp } from '../state/AppContext';
import { contrastTextColor } from '../core/avatars';

export const Navbar: React.FC<{ part?: 'top' | 'bottom' }> = ({ part = 'top' }) => {
  const {
    route,
    navigate,
    activeProfile,
    switchProfileScreen,
    party,
    friendsState,
    remoteDevices,
    friendsDrawerOpen,
    setFriendsDrawerOpen,
    friendsDrawerTab,
    setFriendsDrawerTab,
    canInstallPwa,
    promptInstallPwa,
  } = useApp();

  const unreadFriends =
    (friendsState?.friends.reduce((sum, f) => sum + (f.unread || 0), 0) || 0) +
    (friendsState?.incoming.length || 0) +
    (friendsState?.invites.length || 0);

  const isMainProfile = activeProfile?.profile_index === 1;

  const links = [
    { to: '/', label: 'Startseite', icon: Home },
    { to: '/search', label: 'Suche', icon: Search },
    { to: '/library', label: 'Merkliste', icon: Bookmark },
    { to: '/stats', label: 'Rückblick', icon: BarChart3 },
    { to: '/settings', label: 'Einstellungen', icon: Settings },
  ];

  const isActive = (to: string) => (to === '/' ? route === '/' : route.startsWith(to));

  const openSocial = () => {
    const desired = party || !isMainProfile ? 'party' : 'friends';
    if (friendsDrawerOpen && friendsDrawerTab === desired) {
      setFriendsDrawerOpen(false);
    } else {
      setFriendsDrawerTab(desired);
      setFriendsDrawerOpen(true);
    }
  };

  if (part === 'bottom') {
    return (
      <nav className="bottom-tabbar" aria-label="Mobile Navigation">
        <button className={`tab-btn ${isActive('/') ? 'active' : ''}`} onClick={() => navigate('/')}>
          <Home size={20} />
          <span>Start</span>
        </button>
        <button className={`tab-btn ${isActive('/search') ? 'active' : ''}`} onClick={() => navigate('/search')}>
          <Search size={20} />
          <span>Suche</span>
        </button>
        <button className={`tab-btn ${isActive('/library') ? 'active' : ''}`} onClick={() => navigate('/library')}>
          <Bookmark size={20} />
          <span>Merkliste</span>
        </button>
        <button className="tab-btn" style={{ position: 'relative' }} onClick={openSocial}>
          <Users size={20} color={party ? 'var(--accent)' : undefined} />
          <span>{party ? party.code : isMainProfile ? 'Freunde' : 'Party'}</span>
          {unreadFriends > 0 && <span className="badge-count" style={{ top: 2, right: 12 }}>{unreadFriends}</span>}
        </button>
        <button className={`tab-btn ${isActive('/settings') || isActive('/stats') ? 'active' : ''}`} onClick={() => navigate('/settings')}>
          <Settings size={20} />
          <span>Mehr</span>
        </button>
      </nav>
    );
  }

  return (
    <header className="topbar">
        <button className="topbar-brand" onClick={() => navigate('/')} aria-label="WatchParty Startseite">
          <img src="/web/icons/icon-192.png" alt="WatchParty" />
          <span className="hide-tablet-compact">WatchParty</span>
        </button>

        <nav className="topbar-nav" aria-label="Hauptnavigation">
          {links.map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.to}
                className={`nav-pill ${isActive(item.to) ? 'active' : ''}`}
                onClick={() => navigate(item.to)}
              >
                <Icon size={16} />
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="topbar-right">
          {canInstallPwa && (
            <button
              className="icon-btn"
              title="WatchParty als App installieren (Chrome)"
              onClick={() => void promptInstallPwa()}
              style={{ borderColor: 'rgba(229,9,20,0.45)' }}
            >
              <Download size={15} color="var(--accent)" />
              <span className="hide-xs">App</span>
            </button>
          )}

          {remoteDevices.length > 0 && (
            <button
              className="icon-btn"
              title={`Fernbedienung: ${remoteDevices.map((d) => d.name).join(', ')}`}
              onClick={() => navigate('/settings')}
            >
              <Smartphone size={16} />
              <span className="live-dot" />
            </button>
          )}

          <button
            className={`icon-btn ${party ? 'live-party' : ''}`}
            onClick={openSocial}
            title={party ? `Watch Party aktiv (${party.code})` : 'Freunde & Watch Party'}
          >
            <Users size={16} />
            {party ? (
              <>
                <span className="live-dot" />
                <span>{party.code}</span>
              </>
            ) : (
              <span>{isMainProfile ? 'Freunde' : 'Party'}</span>
            )}
            {unreadFriends > 0 && <span className="badge-count">{unreadFriends}</span>}
          </button>

          <button
            className="avatar-circle"
            style={{
              backgroundColor: activeProfile?.avatar_color_hex || '#E50914',
              color: contrastTextColor(activeProfile?.avatar_color_hex),
            }}
            onClick={switchProfileScreen}
            title={`Profil: ${activeProfile?.name || ''} (wechseln)`}
          >
            {(activeProfile?.resolved_avatar_url || activeProfile?.avatar_url) ? (
              <img src={activeProfile.resolved_avatar_url || activeProfile.avatar_url || ''} alt={activeProfile.name} />
            ) : (
              (activeProfile?.name || 'W').slice(0, 1).toUpperCase()
            )}
          </button>
        </div>
      </header>
  );
};
