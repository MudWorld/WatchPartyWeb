import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/app.css';
import App from './App';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);

// Register Safari-safe PWA Service Worker
if ('serviceWorker' in navigator && window.location.pathname.startsWith('/web')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/web/sw.js', { scope: '/web/' })
      .then((reg) => {
        reg.addEventListener('updatefound', () => {
          const next = reg.installing;
          if (!next) return;
          next.addEventListener('statechange', () => {
            if (next.state === 'installed' && navigator.serviceWorker.controller) {
              next.postMessage('SKIP_WAITING');
            }
          });
        });
      })
      .catch(() => {});
  });
}
