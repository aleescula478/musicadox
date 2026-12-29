const express = require('express');
const cors = require('cors');
const ytSearch = require('yt-search');
const youtubedl = require('yt-dlp-exec');

const app = express();
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  next();
});
app.use(cors({ origin: '*', exposedHeaders: ['Content-Length', 'Content-Range', 'Accept-Ranges'] }));
const urlCache = new Map();
const inFlightResolves = new Map();
const titleCache = new Map();

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

// Flags optimizados para respuesta ultra-rápida (sin reintentos lentos de 1 minuto)
const FAST_YTDLP_FLAGS = {
  dumpSingleJson: true,
  noCheckCertificates: true,
  noWarnings: true,
  noPlaylist: true,
  socketTimeout: 5,
  retries: 0,
  format: 'bestaudio[ext=m4a][protocol^=http]/bestaudio[protocol^=http]'
};

function normalizeSearchTitle(raw) {
  return (raw || '')
    .replace(/[【】\[\]()「」]/g, ' ')
    .replace(/official|music video|mv|lyric video|audio/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

async function resolveTargetSource(videoId, fallbackTitle = '') {
  const cached = urlCache.get(videoId);
  if (cached && Date.now() - cached.ts < 600000) {
    return cached;
  }

  // Si ya se está resolviendo este mismo ID (ej. por pre-calentamiento o Play+Download), esperar esa misma promesa
  if (inFlightResolves.has(videoId)) {
    return inFlightResolves.get(videoId);
  }

  const task = (async () => {
    const watchUrl = ['https:/', 'youtube.com', `watch?v=${videoId}`].join('/');
    const cleanQuery = normalizeSearchTitle(fallbackTitle || titleCache.get(videoId) || '');

    // 1. Intento rápido en YouTube (máximo 4.5 segundos)
    try {
      const info = await Promise.race([
        youtubedl(watchUrl, FAST_YTDLP_FLAGS),
        new Promise((_, rej) => setTimeout(() => rej(new Error('YT_FAST_TIMEOUT')), 4500))
      ]);
      if (info && info.url && info.url.startsWith('http')) {
        const entry = { type: 'direct', target: watchUrl, url: info.url, ts: Date.now() };
        urlCache.set(videoId, entry);
        return entry;
      }
    } catch (_) {}

    // 2. Salto inmediato a SoundCloud sin esperas
    if (cleanQuery) {
      const scTarget = `scsearch1:${cleanQuery}`;
      const entry = { type: 'ytdlp_pipe', target: scTarget, url: null, ts: Date.now() };
      urlCache.set(videoId, entry);
      return entry;
    }

    throw new Error('Sin fuente disponible');
  })();

  inFlightResolves.set(videoId, task);
  try {
    return await task;
  } finally {
    inFlightResolves.delete(videoId);
  }
}

// Pre-calienta en segundo plano las primeras 3 canciones de una búsqueda (de 1 en 1 para no saturar)
async function preWarmTopTracks(videos) {
  for (const v of videos.slice(0, 3)) {
    if (!urlCache.has(v.id)) {
      await resolveTargetSource(v.id, v.title).catch(() => {});
    }
  }
}

app.get('/', (req, res) => {
  res.send('Musicadox Backend v2.8 Turbo activo');
});

app.get('/api/search', async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q) return res.json([]);
    const result = await ytSearch(q);
    const videos = (result.videos || []).slice(0, 15).map((v) => {
      titleCache.set(v.videoId, v.title);
      return {
        id: v.videoId,
        title: v.title,
        artist: v.author?.name || 'YouTube',
        duration: v.seconds || 0,
        coverUrl: v.thumbnail
      };
    });

    res.json(videos);
    // Pre-calentar en segundo plano después de responder al usuario
    preWarmTopTracks(videos);
  } catch (err) {
    res.status(500).json({ error: 'Error buscando' });
  }
});

app.get('/api/stream', async (req, res) => {
  const id = req.query.id;
  if (!id) return res.status(400).end();
  const title = req.query.title || '';

  try {
    const source = await resolveTargetSource(id, title);
    res.setHeader('Access-Control-Allow-Origin', '*');

    if (source.type === 'direct' && source.url) {
      const headers = { 'User-Agent': BROWSER_UA };
      if (req.headers.range) headers.Range = req.headers.range;

      const upstream = await fetch(source.url, { headers, redirect: 'follow' });
      if ((upstream.ok || upstream.status === 206) && upstream.body) {
        res.status(upstream.status);
        ['content-type', 'content-length', 'content-range', 'accept-ranges'].forEach((h) => {
          const val = upstream.headers.get(h);
          if (val) res.setHeader(h, val);
        });
        const reader = upstream.body.getReader();
        req.on('close', () => { try { reader.cancel(); } catch (_) {} });
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          res.write(Buffer.from(value));
        }
        return res.end();
      }
      urlCache.delete(id);
    }

    res.setHeader('Content-Type', 'audio/mpeg');
    const sub = youtubedl.exec(source.target, {
      output: '-',
      noCheckCertificates: true,
      noWarnings: true,
      noPlaylist: true,
      socketTimeout: 6,
      retries: 1,
      format: 'bestaudio/best'
    });
    sub.stdout.pipe(res);
    sub.stderr.on('data', () => {});
    sub.on('error', () => { if (!res.headersSent) res.status(500).end(); });
    req.on('close', () => { try { sub.kill(); } catch (_) {} });
  } catch (err) {
    if (!res.headersSent) res.status(500).end();
  }
});

app.get('/api/download', async (req, res) => {
  const id = req.query.id;
  if (!id) return res.status(400).end();
  const title = req.query.title || '';

  try {
    const source = await resolveTargetSource(id, title);
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Content-Type', 'audio/mpeg');

    const sub = youtubedl.exec(source.target, {
      output: '-',
      noCheckCertificates: true,
      noWarnings: true,
      noPlaylist: true,
      socketTimeout: 6,
      retries: 1,
      format: 'bestaudio/best'
    });

    sub.stdout.pipe(res);
    sub.stderr.on('data', () => {});
    sub.on('error', () => {
      urlCache.delete(id);
      if (!res.headersSent) res.status(500).end();
    });
    req.on('close', () => { try { sub.kill(); } catch (_) {} });
  } catch (err) {
    if (!res.headersSent) res.status(500).end();
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => console.log(`Musicadox Backend v2.8 Turbo activo en puerto ${PORT}`));
