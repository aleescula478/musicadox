import { state } from './02-state.js';
import { storage } from './03-storage.js';
import { audioEngine } from './04-audioEngine.js';
import { ui } from './11-ui.js';

async function bootstrap() {
  try {
    await storage.init();

    const savedSettings = await storage.getMeta('settings');
    if (savedSettings && typeof savedSettings === 'object') {
      Object.assign(state.settings, savedSettings);
    }

    const savedPlaylists = await storage.getMeta('playlists');
    if (Array.isArray(savedPlaylists)) {
      state.playlists = savedPlaylists;
    }

    const savedRecent = await storage.getMeta('recentIds');
    if (Array.isArray(savedRecent)) {
      state.recentIds = savedRecent;
    }

    const storedTracks = await storage.getAllTracks();
    state.tracks = storedTracks.map((t) => {
      if (t.coverBlob instanceof Blob) {
        t.coverUrl = URL.createObjectURL(t.coverBlob);
      }
      return t;
    });

    ui.init();

    if (state.settings.eqPreset) {
      audioEngine.applyEqPreset(state.settings.eqPreset);
    }

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  } catch (err) {
    console.error('[App] Error critico en arranque:', err);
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
  const homeNav = document.querySelector('[data-tab="home"]');
  if (homeNav && !homeNav.classList.contains('active')) {
    homeNav.click();
  }
});
