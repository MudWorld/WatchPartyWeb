import React from 'react';
import {
  Bookmark,
  BarChart3,
  Home,
  Search,
  Settings,
  Users,
  Smartphone,
} from 'lucide-react';
import { useApp } from '../state/AppContext';

export const Navbar: React.FC = () => {
  const {
    route,
    navigate,
    activeProfile,
    switchProfileScreen,
    party,
    friendsState,
    remoteDevices,
    setFriendsDrawerOpen,
    setFriendsDrawerTab,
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
    setFriendsDrawerTab(party || !isMainProfile ? 'party' : 'friends');
    setFriendsDrawerOpen(true);
  };

  return (
    <>
      <header className="topbar">
        <button className="topbar-brand" onClick={() => navigate('/')} aria-label="WatchParty Startseite">
          <img src="/web/icons/icon-192.png" alt="WatchParty" />
          <span>WatchParty</span>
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
            style={{ backgroundColor: activeProfile?.avatar_color_hex || '#E50914' }}
            onClick={switchProfileScreen}
            title={`Profil: ${activeProfile?.name || ''} (wechseln)`}
          >
            {activeProfile?.avatar_url ? (
              <img src={activeProfile.avatar_url} alt={activeProfile.name} />
            ) : (
              (activeProfile?.name || 'W').slice(0, 1).toUpperCase()
            )}
          </button>
        </div>
      </header>

      {/* Mobile Bottom Tab Bar (Safari Home Screen native navigation) */}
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
    </>
  );
};
