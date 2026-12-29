const DB_NAME = 'MusicadoxDB';
const DB_VERSION = 1;

class StorageService {
  constructor() {
    this.db = null;
    this.useMemoryFallback = false;
    this.memStores = {
      tracks: new Map(),
      lyrics: new Map(),
      ignored: new Set(),
      meta: new Map()
    };
  }

  async init() {
    if (!('indexedDB' in window)) {
      this.useMemoryFallback = true;
      return;
    }

    return new Promise((resolve) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('tracks')) {
          db.createObjectStore('tracks', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('lyrics')) {
          db.createObjectStore('lyrics', { keyPath: 'trackId' });
        }
        if (!db.objectStoreNames.contains('ignored')) {
          db.createObjectStore('ignored', { keyPath: 'fingerprint' });
        }
        if (!db.objectStoreNames.contains('meta')) {
          db.createObjectStore('meta', { keyPath: 'key' });
        }
      };

      request.onsuccess = (e) => {
        this.db = e.target.result;
        resolve();
      };

      request.onerror = () => {
        console.warn('[Storage] IndexedDB bloqueado, usando memoria temporal.');
        this.useMemoryFallback = true;
        resolve();
      };
    });
  }

  _tx(storeName, mode = 'readonly') {
    return this.db.transaction(storeName, mode).objectStore(storeName);
  }

  // --- TRACKS ---
  async saveTrack(track) {
    if (this.useMemoryFallback) {
      this.memStores.tracks.set(track.id, track);
      return;
    }
    return new Promise((resolve, reject) => {
      const req = this._tx('tracks', 'readwrite').put(track);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  async getAllTracks() {
    if (this.useMemoryFallback) {
      return Array.from(this.memStores.tracks.values());
    }
    return new Promise((resolve) => {
      const req = this._tx('tracks', 'readonly').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    });
  }

  async deleteTrack(id) {
    if (this.useMemoryFallback) {
      this.memStores.tracks.delete(id);
      return;
    }
    return new Promise((resolve) => {
      const req = this._tx('tracks', 'readwrite').delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    });
  }

  // --- LYRICS ---
  async saveLyrics(trackId, lrcData) {
    if (this.useMemoryFallback) {
      this.memStores.lyrics.set(trackId, { trackId, ...lrcData });
      return;
    }
    return new Promise((resolve) => {
      const req = this._tx('lyrics', 'readwrite').put({ trackId, ...lrcData });
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    });
  }

  async getLyrics(trackId) {
    if (this.useMemoryFallback) {
      return this.memStores.lyrics.get(trackId) || null;
    }
    return new Promise((resolve) => {
      const req = this._tx('lyrics', 'readonly').get(trackId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  }

  // --- IGNORED FINGERPRINTS ---
  async addIgnored(fingerprint) {
    if (!fingerprint) return;
    if (this.useMemoryFallback) {
      this.memStores.ignored.add(fingerprint);
      return;
    }
    return new Promise((resolve) => {
      const req = this._tx('ignored', 'readwrite').put({ fingerprint });
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    });
  }

  async getAllIgnored() {
    if (this.useMemoryFallback) {
      return new Set(this.memStores.ignored);
    }
    return new Promise((resolve) => {
      const req = this._tx('ignored', 'readonly').getAll();
      req.onsuccess = () => {
        const set = new Set((req.result || []).map((item) => item.fingerprint));
        resolve(set);
      };
      req.onerror = () => resolve(new Set());
    });
  }

  async clearIgnored() {
    if (this.useMemoryFallback) {
      this.memStores.ignored.clear();
      return;
    }
    return new Promise((resolve) => {
      const req = this._tx('ignored', 'readwrite').clear();
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    });
  }

  // --- SETTINGS & META ---
  async saveMeta(key, value) {
    try {
      localStorage.setItem(`musicadox_${key}`, JSON.stringify(value));
    } catch (_) {}
    if (!this.useMemoryFallback && this.db) {
      try {
        this._tx('meta', 'readwrite').put({ key, value });
      } catch (_) {}
    }
  }

  async getMeta(key, fallback = null) {
    try {
      const raw = localStorage.getItem(`musicadox_${key}`);
      if (raw !== null) return JSON.parse(raw);
    } catch (_) {}
    return fallback;
  }

  // --- CALCULO DE ESPACIO USADO ---
  async estimateUsageMB() {
    const tracks = await this.getAllTracks();
    let totalBytes = 0;
    for (const t of tracks) {
      if (t.audioBlob && t.audioBlob.size) totalBytes += t.audioBlob.size;
      if (t.coverBlob && t.coverBlob.size) totalBytes += t.coverBlob.size;
    }
    return (totalBytes / (1024 * 1024)).toFixed(1);
  }
}

export const storage = new StorageService();
