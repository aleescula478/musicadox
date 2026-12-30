import { bus } from './01-eventBus.js';
import { state, DEFAULT_COVER } from './02-state.js';

const getBackendUrl = () =>
  (localStorage.getItem('musicadox_backend_url') || ['https:/', 'musicadox' + '.onrender.com'].join('/')).replace(/\/+$/, '');

const AUDIUS_NODES = [
  ['https:/', 'api.audius.co'].join('/'),
  ['https:/', 'discoveryprovider.audius.co'].join('/'),
  ['https:/', 'discoveryprovider2.audius.co'].join('/')
];

class SearchApiService {
  constructor() {
    this.debounceTimer = null;
    this.activeRequestId = 0;
    this.searchCache = new Map();
  }

  searchWithDebounce(query, callback) {
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
    }

    const clean = (query || '').trim();
    if (!clean) {
      this.activeRequestId++;
      if (typeof callback === 'function') {
        callback({ status: 'empty', results: [], query: '' });
      }
      return;
    }

    const cacheKey = clean.toLowerCase();
    if (this.searchCache.has(cacheKey)) {
      const cached = this.searchCache.get(cacheKey);
      if (typeof callback === 'function') {
        callback({ status: 'success', results: cached, query: clean });
      }
      return;
    }

    if (typeof callback === 'function') {
      callback({ status: 'loading', results: [], query: clean });
    }

    this.debounceTimer = setTimeout(() => {
      this._executeSearch(clean, callback);
    }, 350);
  }

  async _executeSearch(clean, callback) {
    const reqId = ++this.activeRequestId;
    const cacheKey = clean.toLowerCase();

    try {
      const backendPromise = this._searchBackend(clean);
      const audiusPromise = this._searchAudius(clean);

      const backendTracks = await backendPromise;
      if (reqId !== this.activeRequestId) return;

      if (backendTracks.length > 0) {
        this.searchCache.set(cacheKey, backendTracks);
        if (typeof callback === 'function') {
          callback({ status: 'success', results: backendTracks, query: clean });
        }
        return;
      }

      const audiusTracks = await audiusPromise;
      if (reqId !== this.activeRequestId) return;

      if (audiusTracks.length > 0) {
        this.searchCache.set(cacheKey, audiusTracks);
      }
      if (typeof callback === 'function') {
        callback({ status: 'success', results: audiusTracks, query: clean });
      }
    } catch (err) {
      if (reqId !== this.activeRequestId) return;
      if (typeof callback === 'function') {
        callback({ status: 'error', message: 'Error de conexión al buscar', results: [], query: clean });
      }
    }
  }

  async _searchBackend(query) {
    const base = getBackendUrl();
    if (!base) return [];

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);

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
          isFullTrack: true,
          sourceType: 'youtube'
        };
      });
    } catch (_) {
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  async _searchAudius(query) {
    for (const node of AUDIUS_NODES) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 6000);
      try {
        const url = `${node}/v1/tracks/search?query=${encodeURIComponent(query)}&limit=15&app_name=Musicadox`;
        const res = await fetch(url, { signal: controller.signal });
        clearTimeout(timer);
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
              isFullTrack: true,
              sourceType: 'audius'
            };
          });
      } catch (_) {
        clearTimeout(timer);
      }
    }
    return [];
  }
}

export const searchApi = new SearchApiService();

if (getBackendUrl()) {
  fetch(getBackendUrl(), { mode: 'no-cors' }).catch(() => {});
}
