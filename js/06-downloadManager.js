import { bus } from './01-eventBus.js';
import { state, DEFAULT_COVER } from './02-state.js';
import { storage } from './03-storage.js';

class DownloadManager {
  constructor() {
    this.activeSet = new Set();
    this.queue = [];
    this.isProcessingQueue = false;
    this.wakeLock = null;
  }

  isDownloading(trackId) {
    return this.activeSet.has(trackId);
  }

  isAlreadySaved(trackId) {
    return state.tracks.some((t) => t.id === trackId && t.audioBlob instanceof Blob);
  }

  async _acquireWakeLock() {
    try {
      if ('wakeLock' in navigator && !this.wakeLock) {
        this.wakeLock = await navigator.wakeLock.request('screen');
      }
    } catch (_) {}
  }

  async _releaseWakeLock() {
    try {
      if (this.wakeLock) {
        await this.wakeLock.release();
        this.wakeLock = null;
      }
    } catch (_) {}
  }

  async downloadToApp(track) {
    if (!track || !track.streamUrl) {
      bus.emit('TOAST', 'Esta pista no tiene enlace de descarga');
      return;
    }

    if (this.activeSet.has(track.id)) {
      bus.emit('TOAST', 'Esta canción ya está en cola de descarga');
      return;
    }

    if (this.isAlreadySaved(track.id)) {
      bus.emit('TOAST', 'Esta canción ya está guardada sin internet');
      return;
    }

    this.activeSet.add(track.id);
    state.activeDownloads.set(track.id, { track, progress: 1 });
    this.queue.push(track);

    bus.emit('DOWNLOADS_UPDATED');
    bus.emit('TOAST', this.isProcessingQueue ? `En cola: "${track.title}"` : `Descargando "${track.title}"...`);

    this._processNextInQueue();
  }

  async _processNextInQueue() {
    if (this.isProcessingQueue || this.queue.length === 0) return;
    this.isProcessingQueue = true;
    await this._acquireWakeLock();

    const track = this.queue.shift();

    try {
      let audioBlob = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          audioBlob = await this._fetchAudioBlobWithProgress(track);
          if (audioBlob && audioBlob.size >= 32768) break;
        } catch (err) {
          if (attempt === 2) throw err;
          state.activeDownloads.set(track.id, { track, progress: 5 });
          bus.emit('DOWNLOAD_PROGRESS', { trackId: track.id, progress: 5 });
          await new Promise((r) => setTimeout(r, 1500));
        }
      }

      if (!audioBlob || audioBlob.size < 32768) {
        throw new Error('Archivo vacío o incompleto');
      }

      let coverBlob = null;
      let localCoverUrl = track.coverUrl || DEFAULT_COVER;
      if (track.coverUrl && track.coverUrl.startsWith('http')) {
        try {
          const imgRes = await fetch(track.coverUrl);
          if (imgRes.ok) {
            coverBlob = await imgRes.blob();
            localCoverUrl = URL.createObjectURL(coverBlob);
          }
        } catch (_) {}
      }

      const existing = state.tracks.find((t) => t.id === track.id);
      const savedTrack = {
        ...(existing || track),
        id: track.id,
        title: track.title,
        artist: track.artist,
        duration: track.duration || 0,
        coverUrl: localCoverUrl,
        coverBlob,
        audioBlob,
        sourceType: 'downloaded',
        liked: existing ? existing.liked : false,
        addedAt: Date.now()
      };

      await storage.saveTrack(savedTrack);

      const idx = state.tracks.findIndex((t) => t.id === savedTrack.id);
      if (idx !== -1) state.tracks[idx] = savedTrack;
      else state.tracks.unshift(savedTrack);

      if (state.currentTrack && state.currentTrack.id === savedTrack.id) {
        state.currentTrack = savedTrack;
      }

      bus.emit('LIBRARY_UPDATED');
      bus.emit('TOAST', `✅ "${track.title}" lista sin internet`);
    } catch (err) {
      console.error('[DownloadManager] Fallo:', err);
      bus.emit('TOAST', `❌ No disponible en servidor: "${track.title}"`);
    } finally {
      this.activeSet.delete(track.id);
      state.activeDownloads.delete(track.id);
      bus.emit('DOWNLOADS_UPDATED');
      this.isProcessingQueue = false;
      if (this.queue.length === 0) {
        await this._releaseWakeLock();
      }
      this._processNextInQueue();
    }
  }

  async _fetchAudioBlobWithProgress(track) {
    const dlUrl = track.streamUrl.replace('/api/stream?', '/api/download?');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);

    try {
      const response = await fetch(dlUrl, { signal: controller.signal });
      if (!response.ok) throw new Error('Error de servidor');

      const contentLength = Number(response.headers.get('content-length')) || 0;
      const reader = response.body ? response.body.getReader() : null;

      if (!reader) {
        const b = await response.blob();
        return b;
      }

      const chunks = [];
      let received = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;

        const progress =
          contentLength > 0
            ? Math.min(99, Math.round((received / contentLength) * 100))
            : Math.min(95, Math.max(5, Math.round(received / 45000)));

        state.activeDownloads.set(track.id, { track, progress });
        bus.emit('DOWNLOAD_PROGRESS', { trackId: track.id, progress });
      }

      return new Blob(chunks, { type: 'audio/mpeg' });
    } finally {
      clearTimeout(timer);
    }
  }

  async exportToDevice(track) {
    if (!track) return;
    try {
      let blob = track.audioBlob;
      if (!blob && track.fileHandle) {
        blob = await track.fileHandle.getFile();
      }
      if (!blob && track.streamUrl) {
        bus.emit('TOAST', 'Preparando archivo MP3 para guardar...');
        const dlUrl = track.streamUrl.replace('/api/stream?', '/api/download?');
        const res = await fetch(dlUrl);
        if (!res.ok) throw new Error('Error de red');
        blob = await res.blob();
      }
      if (!blob) {
        bus.emit('TOAST', 'No hay audio disponible para exportar');
        return;
      }

      const safeName = `${track.artist || 'Musicadox'} - ${track.title || 'Pista'}`
        .replace(/[\\/:*?"<>|]/g, '')
        .trim();

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${safeName}.mp3`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 3000);

      bus.emit('TOAST', '📱 Guardando MP3 en tu dispositivo');
    } catch (_) {
      bus.emit('TOAST', 'No se pudo exportar el archivo al dispositivo');
    }
  }
}

export const downloadManager = new DownloadManager();
