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
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

const FAST_YTDLP_FLAGS = {
  dumpSingleJson: true,
  noCheckCertificates: true,
  noWarnings: true,
  noPlaylist: true,
  socketTimeout: 12,
  retries: 1,
  extractorArgs: 'youtube:player_client=android,ios,web',
  format: 'bestaudio[ext=m4a][protocol^=http]/bestaudio[protocol^=http]/bestaudio'
};

function setBoundedCache(map, key, value, max = 200) {
  if (map.size >= max) {
    const firstKey = map.keys().next().value;
    map.delete(firstKey);
  }
  map.set(key, value);
}

function normalizeSearchTitle(raw) {
  return (raw || '')
    .replace(/[【】\[\]()「」『』]/g, ' ')
    .replace(/official|music video|mv|lyric video|audio|歌ってみた|歌いました|cover/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildSoundCloudFallback(videoId, fallbackTitle = '') {
  const rawTitle = fallbackTitle || titleCache.get(videoId) || '';
  const cleanQuery = normalizeSearchTitle(rawTitle);
  const scQuery = cleanQuery || rawTitle.trim();
  if (!scQuery) return null;
  return { type: 'ytdlp_pipe', target: `scsearch1:${scQuery}`, url: null, ts: Date.now() };
}

async function resolveTargetSource(videoId, fallbackTitle = '') {
  const cached = urlCache.get(videoId);
  if (cached && Date.now() - cached.ts < 600000) {
    return cached;
  }

  if (inFlightResolves.has(videoId)) {
    return inFlightResolves.get(videoId);
  }

  const task = (async () => {
    const watchUrl = ['https:/', 'youtube.com', `watch?v=${videoId}`].join('/');

    // 1. Intento en YouTube con cliente móvil (evita bloqueo en Render)
    try {
      const info = await Promise.race([
        youtubedl(watchUrl, FAST_YTDLP_FLAGS),
        new Promise((_, rej) => setTimeout(() => rej(new Error('YT_FAST_TIMEOUT')), 12000))
      ]);
      if (info && info.url && info.url.startsWith('http')) {
        const entry = { type: 'direct', target: watchUrl, url: info.url, ts: Date.now() };
        setBoundedCache(urlCache, videoId, entry);
        return entry;
      }
    } catch (_) {}

    // 2. Respaldo limpio en SoundCloud
    const scEntry = buildSoundCloudFallback(videoId, fallbackTitle);
    if (scEntry) {
      setBoundedCache(urlCache, videoId, scEntry);
      return scEntry;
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

async function pipeAudioResponse(req, res, id, title, isDownload = false) {
  let source = await resolveTargetSource(id, title);
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (source.type === 'direct' && source.url) {
    try {
      const headers = { 'User-Agent': BROWSER_UA };
      if (!isDownload && req.headers.range) headers.Range = req.headers.range;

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
          if (!res.writableEnded) {
            res.write(Buffer.from(value));
          }
        }
        if (!res.writableEnded) res.end();
        return;
      }
    } catch (_) {}

    // Si el stream directo de YouTube fue rechazado, saltar directo a SoundCloud
    urlCache.delete(id);
    const fallback = buildSoundCloudFallback(id, title);
    if (fallback) {
      source = fallback;
      setBoundedCache(urlCache, id, fallback);
    }
  }

  res.setHeader('Content-Type', 'audio/mpeg');
  const ytdlpOpts = {
    output: '-',
    noCheckCertificates: true,
    noWarnings: true,
    noPlaylist: true,
    socketTimeout: 15,
    retries: 1,
    format: 'bestaudio/best'
  };
  if (source.target.includes('youtube')) {
    ytdlpOpts.extractorArgs = 'youtube:player_client=android,ios,web';
  }

  const sub = youtubedl.exec(source.target, ytdlpOpts);
  sub.stdout.pipe(res);
  sub.stderr.on('data', () => {});
  sub.on('error', () => {
    urlCache.delete(id);
    if (!res.headersSent) res.status(500).end();
  });
  req.on('close', () => { try { sub.kill(); } catch (_) {} });
}

app.get('/', (req, res) => {
  res.send('Musicadox Backend v3.0 Cloud Blindado activo');
});

app.get('/api/search', async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q) return res.json([]);
    const result = await ytSearch(q);
    const videos = (result.videos || []).slice(0, 15).map((v) => {
      setBoundedCache(titleCache, v.videoId, v.title);
      return {
        id: v.videoId,
        title: v.title,
        artist: v.author?.name || 'YouTube',
        duration: v.seconds || 0,
        coverUrl: v.thumbnail
      };
    });
    res.json(videos);
  } catch (err) {
    res.status(500).json({ error: 'Error buscando' });
  }
});

app.get('/api/stream', async (req, res) => {
  const id = req.query.id;
  if (!id) return res.status(400).end();
  try {
    await pipeAudioResponse(req, res, id, req.query.title || '', false);
  } catch (_) {
    if (!res.headersSent) res.status(500).end();
  }
});

app.get('/api/download', async (req, res) => {
  const id = req.query.id;
  if (!id) return res.status(400).end();
  try {
    await pipeAudioResponse(req, res, id, req.query.title || '', true);
  } catch (_) {
    if (!res.headersSent) res.status(500).end();
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => console.log(`Musicadox Backend v3.0 Cloud Blindado activo en puerto ${PORT}`));
