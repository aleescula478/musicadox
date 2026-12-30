import { bus } from './01-eventBus.js';
import { state, DEFAULT_COVER } from './02-state.js';

const getBackendUrl = () =>
  (localStorage.getItem('musicadox_backend_url') || ['https:/', 'musicadox' + '.onrender.com'].join('/')).replace(/\/+$/, '');

const AUDIUS_NODES = [
  ['https:/', 'api.audius.co'].join('/'),
  ['https:/', 'discoveryprovider.audius.co'].join('/'),
  ['https:/', 'discoveryprovider2.audius.co'].join('/'),
  ['https:/', 'discoveryprovider3.audius.co'].join('/')
];

function fetchWithTimeout(url, options = {}, timeoutMs = 25000) {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(id));
}

class SearchApiService {
  constructor() {
    this.activeController = null;
    this.searchCache = new Map();
  }

  async search(query) {
    const clean = (query || '').trim();
    if (!clean) {
      state.searchResults = [];
      bus.emit('SEARCH_RESULTS_UPDATED');
      return [];
    }

    const cacheKey = clean.toLowerCase();
    if (this.searchCache.has(cacheKey)) {
      const cached = this.searchCache.get(cacheKey);
      state.searchResults = cached;
      bus.emit('SEARCH_RESULTS_UPDATED');
      return cached;
    }

    if (this.activeController) {
      this.activeController.abort();
    }
    this.activeController = new AbortController();
    const signal = this.activeController.signal;

    state.isSearching = true;
    bus.emit('SEARCH_STATE_CHANGED', true);

    try {
      const [localResult, audiusResult] = await Promise.allSettled([
        this._searchBackend(clean, signal),
        this._searchAudius(clean, signal)
      ]);

      if (signal.aborted) return [];

      const localTracks = localResult.status === 'fulfilled' ? localResult.value : [];
      const audiusTracks = audiusResult.status === 'fulfilled' ? audiusResult.value : [];

      const merged = [];
      const seenKeys = new Set();

      // Priorizar siempre el catálogo completo de YouTube/Backend primero
      for (const item of [...localTracks, ...audiusTracks]) {
        const key = `${item.title.toLowerCase().trim()}__${item.artist.toLowerCase().trim()}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          merged.push(item);
        }
      }

      if (merged.length > 0) {
        this.searchCache.set(cacheKey, merged);
      }
      state.searchResults = merged;
      return merged;
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.warn('[SearchApi] Error en búsqueda:', err);
      }
      return [];
    } finally {
      if (!signal.aborted) {
        state.isSearching = false;
        bus.emit('SEARCH_STATE_CHANGED', false);
        bus.emit('SEARCH_RESULTS_UPDATED');
      }
    }
  }

  async _searchBackend(query, parentSignal) {
    const base = getBackendUrl();
    if (!base) return [];

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    if (parentSignal) {
      parentSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }

    try {
      const res = await fetch(`${base}/api/search?q=${encodeURIComponent(query)}`, {
        signal: controller.signal
      });
      if (!res.ok) return [];
      const list = await res.json();
      if (!Array.isArray(list)) return [];

      return list.map((item) => {
        const id = String(item.id || '');
        const title = item.title || 'Sin título';
        return {
          id: `yt_${id}`,
          title,
          artist: item.artist || 'YouTube',
          duration: Number(item.duration) || 0,
          coverUrl: item.coverUrl || DEFAULT_COVER,
          streamUrl: `${base}/api/stream?id=${encodeURIComponent(id)}&title=${encodeURIComponent(title)}`,
          sourceType: 'youtube'
        };
      });
    } catch (_) {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  async _searchAudius(query, parentSignal) {
    for (const node of AUDIUS_NODES) {
      if (parentSignal && parentSignal.aborted) return [];
      try {
        const url = `${node}/v1/tracks/search?query=${encodeURIComponent(query)}&limit=15&app_name=Musicadox`;
        const res = await fetchWithTimeout(url, { signal: parentSignal }, 8000);
        if (!res.ok) continue;

        const json = await res.json();
        const tracks = Array.isArray(json.data) ? json.data : [];

        return tracks
          .filter((item) => item && item.id && item.title)
          .map((item) => {
            const artwork = item.artwork || {};
            const cover = artwork['480x480'] || artwork['150x150'] || DEFAULT_COVER;
            return {
              id: `audius_${item.id}`,
              title: item.title,
              artist: (item.user && item.user.name) || 'Artista Independiente',
              duration: Number(item.duration) || 0,
              coverUrl: cover,
              streamUrl: `${node}/v1/tracks/${item.id}/stream?app_name=Musicadox`,
              sourceType: 'audius'
            };
          });
      } catch (_) {
        continue;
      }
    }
    return [];
  }
}

export const searchApi = new SearchApiService();

if (getBackendUrl()) {
  fetch(getBackendUrl(), { mode: 'no-cors' }).catch(() => {});
}
