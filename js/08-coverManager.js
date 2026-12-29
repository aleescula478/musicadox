import { bus } from './01-eventBus.js';
import { state, DEFAULT_COVER } from './02-state.js';
import { storage } from './03-storage.js';

class CoverManager {
  // Extraer portada incrustada de etiquetas ID3v2 en archivos MP3 locales
  async extractFromAudioFile(file) {
    try {
      const slice = file.slice(0, Math.min(file.size, 524288)); // Primeros 512 KB
      const buffer = await slice.arrayBuffer();
      const view = new DataView(buffer);

      if (
        view.byteLength < 10 ||
        view.getUint8(0) !== 0x49 || // I
        view.getUint8(1) !== 0x44 || // D
        view.getUint8(2) !== 0x33    // 3
      ) {
        return null;
      }

      const tagSize =
        ((view.getUint8(6) & 0x7f) << 21) |
        ((view.getUint8(7) & 0x7f) << 14) |
        ((view.getUint8(8) & 0x7f) << 7) |
        (view.getUint8(9) & 0x7f);

      const limit = Math.min(view.byteLength, tagSize + 10);
      let offset = 10;

      while (offset + 10 < limit) {
        const frameId = String.fromCharCode(
          view.getUint8(offset),
          view.getUint8(offset + 1),
          view.getUint8(offset + 2),
          view.getUint8(offset + 3)
        );
        const frameSize = view.getUint32(offset + 4);
        if (frameSize <= 0 || offset + 10 + frameSize > limit) break;

        if (frameId === 'APIC') {
          const dataStart = offset + 10;
          const bytes = new Uint8Array(buffer, dataStart, frameSize);
          // Buscar cabecera JPEG (FF D8) o PNG (89 50 4E 47)
          let imgStart = -1;
          let mime = 'image/jpeg';

          for (let i = 1; i < bytes.length - 4; i++) {
            if (bytes[i] === 0xff && bytes[i + 1] === 0xd8) {
              imgStart = i;
              mime = 'image/jpeg';
              break;
            }
            if (
              bytes[i] === 0x89 &&
              bytes[i + 1] === 0x50 &&
              bytes[i + 2] === 0x4e &&
              bytes[i + 3] === 0x47
            ) {
              imgStart = i;
              mime = 'image/png';
              break;
            }
          }

          if (imgStart !== -1) {
            const rawBlob = new Blob([bytes.slice(imgStart)], { type: mime });
            return await this.compressToSquareBlob(rawBlob, 500);
          }
        }
        offset += 10 + frameSize;
      }
    } catch (_) {}
    return null;
  }

  // Redimensionar y recortar automáticamente 1:1 para ahorrar RAM y almacenamiento
  async compressToSquareBlob(imageFileOrBlob, size = 600) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(imageFileOrBlob);
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');

          const minSide = Math.min(img.width, img.height);
          const sx = (img.width - minSide) / 2;
          const sy = (img.height - minSide) / 2;

          ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);
          canvas.toBlob(
            (blob) => {
              URL.revokeObjectURL(url);
              resolve(blob || imageFileOrBlob);
            },
            'image/jpeg',
            0.85
          );
        } catch (_) {
          URL.revokeObjectURL(url);
          resolve(imageFileOrBlob);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        resolve(null);
      };
      img.src = url;
    });
  }

  // Descargar la carátula actual en alta calidad al dispositivo
  async downloadCoverImage(track) {
    if (!track) return;
    const src = track.coverUrl || DEFAULT_COVER;
    const safeName = `${track.title || 'Portada_Musicadox'}`
      .replace(/[\\/:*?"<>|]/g, '')
      .trim();

    try {
      if (track.coverBlob instanceof Blob) {
        this._triggerDownload(track.coverBlob, `${safeName}.jpg`);
        return;
      }

      const res = await fetch(src, { mode: 'cors' });
      if (!res.ok) throw new Error('Fetch directo bloqueado');
      const blob = await res.blob();
      this._triggerDownload(blob, `${safeName}.jpg`);
    } catch (_) {
      // Respaldo vía Canvas o apertura directa si CORS restringe descarga
      try {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        await new Promise((res, rej) => {
          img.onload = res;
          img.onerror = rej;
          img.src = src;
        });
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || 500;
        canvas.height = img.naturalHeight || 500;
        canvas.getContext('2d').drawImage(img, 0, 0);
        canvas.toBlob((blob) => {
          if (blob) this._triggerDownload(blob, `${safeName}.jpg`);
          else window.open(src, '_blank');
        }, 'image/jpeg', 0.92);
      } catch (_) {
        window.open(src, '_blank');
        bus.emit('TOAST', 'Imagen abierta en pestaña para guardar');
      }
    }
  }

  _triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 2500);
    bus.emit('TOAST', '🖼️ Portada descargada en tu galería');
  }

  // Actualizar portada y metadatos de una canción
  async updateTrackCoverAndMeta(trackId, { title, artist, newImageFile }) {
    const idx = state.tracks.findIndex((t) => t.id === trackId);
    let target = idx !== -1 ? state.tracks[idx] : state.currentTrack;
    if (!target) return;

    let coverBlob = target.coverBlob || null;
    let coverUrl = target.coverUrl || DEFAULT_COVER;

    if (newImageFile) {
      const compressed = await this.compressToSquareBlob(newImageFile, 600);
      if (compressed) {
        coverBlob = compressed;
        coverUrl = URL.createObjectURL(compressed);
      }
    }

    const updated = {
      ...target,
      title: (title || target.title).trim(),
      artist: (artist || target.artist).trim(),
      coverBlob,
      coverUrl
    };

    if (idx !== -1) {
      state.tracks[idx] = updated;
      await storage.saveTrack(updated);
    }

    if (state.currentTrack && state.currentTrack.id === updated.id) {
      state.currentTrack = updated;
      bus.emit('TRACK_CHANGED', updated);
    }

    bus.emit('LIBRARY_UPDATED');
    bus.emit('TOAST', '✅ Cambios guardados');
  }
}

export const coverManager = new CoverManager();
