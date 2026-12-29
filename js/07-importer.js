import { bus } from './01-eventBus.js';
import { state, DEFAULT_COVER } from './02-state.js';
import { storage } from './03-storage.js';
import { coverManager } from './08-coverManager.js';

const AUDIO_EXTENSIONS = ['.mp3', '.m4a', '.wav', '.ogg', '.flac', '.aac', '.opus'];

class ImporterService {
  constructor() {
    this.isImporting = false;
  }

  _buildFingerprint(file) {
    return `${file.name.toLowerCase()}_${file.size}`;
  }

  _parseFileName(filename) {
    const clean = filename.replace(/\.[^/.]+$/, '').trim();
    if (clean.includes(' - ')) {
      const parts = clean.split(' - ');
      return {
        artist: parts[0].trim() || 'Artista local',
        title: parts.slice(1).join(' - ').trim() || clean
      };
    }
    return { artist: 'Archivo local', title: clean };
  }

  _isValidAudioFile(file) {
    if (!file) return false;
    if (file.type && file.type.startsWith('audio/')) return true;
    const lower = file.name.toLowerCase();
    return AUDIO_EXTENSIONS.some((ext) => lower.endsWith(ext));
  }

  async _getAudioDuration(file) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const tempAudio = new Audio();
      tempAudio.preload = 'metadata';
      tempAudio.onloadedmetadata = () => {
        const dur = isFinite(tempAudio.duration) ? Math.round(tempAudio.duration) : 0;
        URL.revokeObjectURL(url);
        resolve(dur);
      };
      tempAudio.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(0);
      };
      tempAudio.src = url;
    });
  }

  // Escaneo automático de carpeta (File System Access API)
  async scanDirectory() {
    if (!('showDirectoryPicker' in window)) {
      bus.emit('TOAST', 'Tu navegador usará selección múltiple de archivos');
      document.getElementById('hiddenAudioInput')?.click();
      return;
    }

    try {
      const dirHandle = await window.showDirectoryPicker({ mode: 'read' });
      bus.emit('TOAST', 'Escaneando carpeta de música...');
      const entries = [];
      await this._collectHandlesRecursive(dirHandle, entries);
      await this._processBatch(entries, true);
    } catch (err) {
      if (err.name !== 'AbortError') {
        console.warn('[Importer] Fallback a selector clásico:', err);
        document.getElementById('hiddenAudioInput')?.click();
      }
    }
  }

  async _collectHandlesRecursive(dirHandle, list, depth = 0) {
    if (depth > 3) return; // Evitar carpetas infinitas
    for await (const entry of dirHandle.values()) {
      if (entry.kind === 'file') {
        const lower = entry.name.toLowerCase();
        if (AUDIO_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
          list.push(entry);
        }
      } else if (entry.kind === 'directory') {
        await this._collectHandlesRecursive(entry, list, depth + 1);
      }
    }
  }

  // Importación manual multiselección
  async importFileList(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    await this._processBatch(files, false);
  }

  async _processBatch(items, isHandleMode) {
    if (this.isImporting) {
      bus.emit('TOAST', 'Ya hay una importación en curso...');
      return;
    }
    this.isImporting = true;

    const ignoredSet = await storage.getAllIgnored();
    const existingFingerprints = new Set(
      state.tracks.map((t) => t.fingerprint).filter(Boolean)
    );

    let addedCount = 0;
    let skippedCount = 0;

    try {
      for (let i = 0; i < items.length; i++) {
        try {
          const item = items[i];
          const file = isHandleMode ? await item.getFile() : item;

          if (!this._isValidAudioFile(file)) {
            skippedCount++;
            continue;
          }

          const fingerprint = this._buildFingerprint(file);

          // Evitar duplicados y respetar canciones quitadas por el usuario
          if (existingFingerprints.has(fingerprint) || ignoredSet.has(fingerprint)) {
            skippedCount++;
            continue;
          }

          const { artist, title } = this._parseFileName(file.name);
          const duration = await this._getAudioDuration(file);
          const coverBlob = await coverManager.extractFromAudioFile(file);
          const coverUrl = coverBlob ? URL.createObjectURL(coverBlob) : DEFAULT_COVER;

          const trackObj = {
            id: `local_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            fingerprint,
            title,
            artist,
            duration,
            coverUrl,
            coverBlob,
            // Si es modo carpeta, guardamos solo el handle ligero (0 MB extra)
            fileHandle: isHandleMode ? item : null,
            // Si es selección manual, guardamos el Blob para que persista offline
            audioBlob: isHandleMode ? null : file,
            sourceType: 'local',
            liked: false,
            addedAt: Date.now()
          };

          await storage.saveTrack(trackObj);
          state.tracks.unshift(trackObj);
          existingFingerprints.add(fingerprint);
          addedCount++;

          // Actualizar UI cada 3 canciones para mantener fluidez total
          if (addedCount % 3 === 0) {
            bus.emit('LIBRARY_UPDATED');
          }
        } catch (_) {
          skippedCount++;
        }
      }

      bus.emit('LIBRARY_UPDATED');
      if (addedCount > 0) {
        bus.emit('TOAST', `✅ ${addedCount} canción(es) agregadas${skippedCount ? ` (${skippedCount} omitidas)` : ''}`);
      } else {
        bus.emit('TOAST', 'No se encontraron canciones nuevas para agregar');
      }
    } finally {
      this.isImporting = false;
    }
  }
}

export const importer = new ImporterService();
