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
    this.activeRequestId = 0;
    this.searchCache = new Map();
  }

  async search(query) {
    const clean = (query || '').trim();
    const reqId = ++this.activeRequestId;

    if (!clean) {
      state.isSearching = false;
      state.searchResults = [];
      bus.emit('SEARCH_STATE_CHANGED', false);
      bus.emit('SEARCH_RESULTS_UPDATED');
      return [];
    }

    const cacheKey = clean.toLowerCase();
    if (this.searchCache.has(cacheKey)) {
      const cached = this.searchCache.get(cacheKey);
      state.isSearching = false;
      state.searchResults = cached;
      bus.emit('SEARCH_STATE_CHANGED', false);
      bus.emit('SEARCH_RESULTS_UPDATED');
      return cached;
    }

    state.isSearching = true;
    bus.emit('SEARCH_STATE_CHANGED', true);

    try {
      // Ejecutar backend principal (YouTube) y respaldo (Audius) sin bloquearse entre sí
      const backendPromise = this._searchBackend(clean);
      const audiusPromise = this._searchAudius(clean);

      const backendTracks = await backendPromise;
      if (reqId !== this.activeRequestId) return [];

      if (backendTracks.length > 0) {
        this.searchCache.set(cacheKey, backendTracks);
        state.searchResults = backendTracks;
        state.isSearching = false;
        bus.emit('SEARCH_STATE_CHANGED', false);
        bus.emit('SEARCH_RESULTS_UPDATED');
        return backendTracks;
      }

      // Solo si el backend no devolvió nada, usar Audius
      const audiusTracks = await audiusPromise;
      if (reqId !== this.activeRequestId) return [];

      if (audiusTracks.length > 0) {
        this.searchCache.set(cacheKey, audiusTracks);
      }
      state.searchResults = audiusTracks;
      return audiusTracks;
    } catch (err) {
      console.warn('[SearchApi] Error en búsqueda:', err);
      if (reqId === this.activeRequestId) {
        state.searchResults = [];
      }
      return [];
    } finally {
      if (reqId === this.activeRequestId) {
        state.isSearching = false;
        bus.emit('SEARCH_STATE_CHANGED', false);
        bus.emit('SEARCH_RESULTS_UPDATED');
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
