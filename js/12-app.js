import { state, DEFAULT_COVER } from './02-state.js';
import { storage } from './03-storage.js';
import { ui } from './11-ui.js';
import './09-lyricsManager.js';
import './10-visualizer.js';

async function bootstrap() {
  try {
    await storage.init();

    // Restaurar ajustes y recientes
    const savedSettings = await storage.getMeta('settings');
    if (savedSettings) {
      state.settings = { ...state.settings, ...savedSettings };
    }

    const savedRecent = await storage.getMeta('recentIds', []);
    if (Array.isArray(savedRecent)) {
      state.recentIds = savedRecent;
    }

    // Cargar pistas guardadas y regenerar URLs temporales para portadas Blob
    const storedTracks = await storage.getAllTracks();
    state.tracks = storedTracks
      .map((t) => {
        let coverUrl = t.coverUrl || DEFAULT_COVER;
        if (t.coverBlob instanceof Blob) {
          coverUrl = URL.createObjectURL(t.coverBlob);
        }
        return { ...t, coverUrl };
      })
      .sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));

    // Iniciar interfaz
    ui.init();

    // Registrar Service Worker para PWA y modo offline
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch((err) => {
        console.warn('[SW] Registro omitido:', err);
      });
    }
  } catch (err) {
    console.error('[App] Error crítico en arranque:', err);
  }
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrap);
} else {
  bootstrap();
}
// Evitar que el botón "Atrás" de Android cierre la app y cancele descargas activas
window.history.pushState({ musicadox: true }, '');
window.addEventListener('popstate', () => {
  window.history.pushState({ musicadox: true }, '');
  const nowPlaying = document.getElementById('nowPlayingView');
  if (nowPlaying && nowPlaying.classList.contains('active')) {
    nowPlaying.classList.remove('active');
    return;
  }
  const homeNav = document.querySelector('.nav-item[data-view="homeView"]');
  if (homeNav && !homeNav.classList.contains('active')) {
    homeNav.click();
  }
});
