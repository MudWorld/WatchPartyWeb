import React, { useEffect, useState } from 'react';
import { AppProvider, useApp } from './state/AppContext';
import { Navbar } from './components/Navbar';
import { LoginPage } from './pages/LoginPage';
import { ProfilePickerPage } from './pages/ProfilePickerPage';
import { HomePage } from './pages/HomePage';
import { SearchPage } from './pages/SearchPage';
import { LibraryPage } from './pages/LibraryPage';
import { DetailPage } from './pages/DetailPage';
import { StatsPage } from './pages/StatsPage';
import { SettingsPage } from './pages/SettingsPage';
import { PlayerOverlay } from './components/PlayerOverlay';
import { FriendsPartyPanel } from './components/FriendsPartyPanel';
import { MediaType } from './core/types';

const Shell: React.FC = () => {
  const {
    booting,
    session,
    profileChosen,
    route,
    playback,
    openPlayer,
    closePlayer,
    friendsDrawerOpen,
    setFriendsDrawerOpen,
    friendsDrawerTab,
    toasts,
    dismissToast,
  } = useApp();

  const [isDesktopDock, setIsDesktopDock] = useState(
    () => typeof window !== 'undefined' && window.innerWidth >= 1200,
  );

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1200px)');
    const onChange = () => setIsDesktopDock(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  if (booting) {
    return (
      <div className="center-screen">
        <img src="/web/icons/icon-192.png" alt="WatchParty" style={{ width: 64, height: 64, borderRadius: 16, marginBottom: 16 }} />
        <div className="spinner" />
      </div>
    );
  }

  if (!session) {
    return <LoginPage />;
  }

  if (!profileChosen) {
    return <ProfilePickerPage />;
  }

  const renderPage = () => {
    if (route.startsWith('/title/')) {
      const parts = route.slice('/title/'.length).split('/');
      const type: MediaType = parts[0] === 'movie' ? 'movie' : 'series';
      const id = decodeURIComponent(parts.slice(1).join('/'));
      return <DetailPage mediaType={type} contentId={id} />;
    }
    if (route.startsWith('/search')) return <SearchPage />;
    if (route.startsWith('/library')) return <LibraryPage />;
    if (route.startsWith('/stats')) return <StatsPage />;
    if (route.startsWith('/settings')) return <SettingsPage />;
    return <HomePage />;
  };

  const dockedOpen = friendsDrawerOpen && !playback && isDesktopDock;

  return (
    <div className={`app-shell ${dockedOpen ? 'with-docked-panel' : ''}`}>
      <Navbar part="top" />

      <div className="app-body">
        <main id="app-main" className="app-main">
          {renderPage()}
        </main>

        {dockedOpen && (
          <FriendsPartyPanel
            docked
            initialTab={friendsDrawerTab}
            onClose={() => setFriendsDrawerOpen(false)}
          />
        )}
      </div>

      <Navbar part="bottom" />

      {friendsDrawerOpen && !playback && !isDesktopDock && (
        <FriendsPartyPanel
          docked={false}
          initialTab={friendsDrawerTab}
          onClose={() => setFriendsDrawerOpen(false)}
        />
      )}

      {playback && (
        <PlayerOverlay
          request={playback}
          onClose={closePlayer}
          onSwitchRequest={(next) => openPlayer(next)}
        />
      )}

      {toasts.length > 0 && (
        <div className="toast-stack">
          {toasts.map((t) => (
            <div key={t.id} className={`toast ${t.kind || 'info'}`}>
              <span style={{ flex: 1 }}>{t.text}</span>
              {t.actionLabel && t.onAction && (
                <button
                  className="btn btn-primary btn-sm"
                  onClick={() => {
                    t.onAction?.();
                    dismissToast(t.id);
                  }}
                >
                  {t.actionLabel}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const App: React.FC = () => (
  <AppProvider>
    <Shell />
  </AppProvider>
);

export default App;
