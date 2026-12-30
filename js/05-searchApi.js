import { DEFAULT_COVER } from './02-state.js';

const getBackendUrl = () =>
  (localStorage.getItem('musicadox_backend_url') || ['https:/', 'musicadox' + '.onrender.com'].join('/')).replace(/\/+$/, '');

const AUDIUS_DISCOVERY = ['https:/', 'api.audius.co'].join('/');
const FALLBACK_AUDIUS_NODES = [
  ['https:/', 'discoveryprovider.audius.co'].join('/'),
  ['https:/', 'discoveryprovider2.audius.co'].join('/'),
  ['https:/', 'discoveryprovider3.audius.co'].join('/')
];

class SearchApiService {
  constructor() {
    this.abortController = null;
    this.debounceTimer = null;
  }

  // Similitud por bigramas (tolerante a palabras pegadas o errores de dedo como "sactellme" -> "satellite")
  _bigramSimilarity(a, b) {
    const s1 = a.toLowerCase().replace(/[^a-z0-9áéíóúñ]/g, '');
    const s2 = b.toLowerCase().replace(/[^a-z0-9áéíóúñ]/g, '');
    if (!s1 || !s2) return 0;
    if (s1 === s2) return 1;
    if (s1.length < 2 || s2.length < 2) return s2.includes(s1) ? 0.8 : 0;

    const getBigrams = (str) => {
      const set = new Map();
      for (let i = 0; i < str.length - 1; i++) {
        const bg = str.slice(i, i + 2);
        set.set(bg, (set.get(bg) || 0) + 1);
      }
      return set;
    };

    const bg1 = getBigrams(s1);
    const bg2 = getBigrams(s2);
    let intersection = 0;

    for (const [bg, count] of bg1.entries()) {
      if (bg2.has(bg)) {
        intersection += Math.min(count, bg2.get(bg));
      }
    }

    return (2 * intersection) / (s1.length - 1 + (s2.length - 1));
  }

  _rankResults(items, query) {
    const q = query.toLowerCase().trim();
    return items
      .map((item) => {
        const title = (item.title || '').toLowerCase();
        const artist = (item.artist || '').toLowerCase();
        const words = `${artist} ${title}`.split(/[\s\-_()【】\[\],.!?:;]+/);
        let score = 0;

        if (artist === q || title === q) score += 150;
        else if (words.includes(q)) score += 115;
        else if (artist.startsWith(q) || title.startsWith(q)) score += 75;
        else if (artist.includes(q) || title.includes(q)) score += 45;

        const sim = Math.max(this._bigramSimilarity(q, title), this._bigramSimilarity(q, artist));
        score += sim * 60;

        if (item.sourceOrigin === 'backend') score += 25;
        return { ...item, _score: score };
      })
      .sort((a, b) => b._score - a._score);
  }

  searchWithDebounce(query, callback, delay = 400) {
    clearTimeout(this.debounceTimer);
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }

    const clean = (query || '').trim();
    if (!clean) {
      callback({ status: 'empty', results: [] });
      return;
    }

    callback({ status: 'loading', results: [] });

    this.debounceTimer = setTimeout(async () => {
      const controller = new AbortController();
      this.abortController = controller;

      try {
        const results = await this._executeHybridSearch(clean, controller.signal);
        if (controller.signal.aborted) return;
        callback({ status: 'done', results, query: clean });
      } catch (err) {
        if (err.name === 'AbortError') return;
        callback({
          status: 'error',
          results: [],
          message: 'No se pudo conectar con los servidores de música. Revisa tu conexión.'
        });
      }
    }, delay);
  }

  async _executeHybridSearch(query, signal) {
    const tasks = [this._searchAudius(query, signal)];
    if (getBackendUrl()) {
      tasks.unshift(this._searchCustomBackend(query, signal));
    }

    const settled = await Promise.allSettled(tasks);
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

    const combined = [];
    const seenIds = new Set();

    for (const res of settled) {
      if (res.status === 'fulfilled' && Array.isArray(res.value)) {
        for (const item of res.value) {
          if (!seenIds.has(item.id) && item.streamUrl) {
            seenIds.add(item.id);
            combined.push(item);
          }
        }
      }
    }

    return this._rankResults(combined, query);
  }

  // MOTOR A: Servidor propio (Catálogo completo de YouTube/Covers)
  async _searchCustomBackend(query, signal) {
    const base = getBackendUrl();
    if (!base) return [];
    const url = `${base}/api/search?q=${encodeURIComponent(query)}`;
    const res = await fetch(url, { signal });
    if (!res.ok) return [];
    const list = await res.json();
    if (!Array.isArray(list)) return [];

    return list.map((t) => ({
      id: `yt_${t.id}`,
      title: (t.title || 'Sin título').trim(),
      artist: (t.artist || 'YouTube Music').trim(),
      duration: Number(t.duration) || 0,
      isFullTrack: true,
      sourceOrigin: 'backend',
      coverUrl: t.coverUrl || DEFAULT_COVER,
      streamUrl: `${base}/api/stream?id=${encodeURIComponent(t.id)}&title=${encodeURIComponent(t.title)}`,
      sourceType: 'online'
    }));
  }

  // MOTOR B: Audius Multi-Nodo (Pistas completas sin límite de 30s)
  async _searchAudius(query, signal) {
    let nodes = [...FALLBACK_AUDIUS_NODES];
    try {
      const reg = await fetch(AUDIUS_DISCOVERY, { signal });
      if (reg.ok) {
        const j = await reg.json();
        if (Array.isArray(j.data) && j.data.length) nodes = j.data.slice(0, 4);
      }
    } catch (_) {}

    for (const node of nodes) {
      try {
        const url = `${node}/v1/tracks/search?query=${encodeURIComponent(query)}&limit=30&app_name=Musicadox`;
        const res = await fetch(url, { signal });
        if (!res.ok) continue;
        const json = await res.json();
        const raw = Array.isArray(json.data) ? json.data : [];

        const list = raw
          .filter((t) => t && t.id && t.title && (t.duration || 0) >= 20)
          .map((t) => ({
            id: `audius_${t.id}`,
            title: t.title.trim(),
            artist: (t.user?.name || 'Artista').trim(),
            duration: t.duration || 0,
            isFullTrack: true,
            sourceOrigin: 'audius',
            coverUrl: t.artwork?.['480x480'] || t.artwork?.['150x150'] || DEFAULT_COVER,
            streamUrl: `${node}/v1/tracks/${t.id}/stream?app_name=Musicadox`,
            sourceType: 'online'
          }));

        if (list.length > 0) return list;
      } catch (e) {
        if (e.name === 'AbortError') throw e;
      }
    }
    return [];
  }
}

export const searchApi = new SearchApiService();
if (getBackendUrl()) {
  fetch(getBackendUrl(), { mode: 'no-cors' }).catch(() => {});
}