const express = require('express');
const cors = require('cors');
const ytSearch = require('yt-search');
const youtubedl = require('yt-dlp-exec');
const fs = require('fs');
const path = require('path');
const os = require('os');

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

const AUDIUS_NODES = [
  ['https:/', 'discoveryprovider.audius.co'].join('/'),
  ['https:/', 'discoveryprovider2.audius.co'].join('/'),
  ['https:/', 'discoveryprovider3.audius.co'].join('/')
];

function setBoundedCache(map, key, value, max = 250) {
  if (map.size >= max) {
    const firstKey = map.keys().next().value;
    map.delete(firstKey);
  }
  map.set(key, value);
}

function buildCleanQueries(raw) {
  const base = (raw || '')
    .replace(/[【】\[\]()「」『』|•·]/g, ' ')
    .replace(/official|music video|mv|lyric video|lyrics|audio|full|ver\.?|version|歌ってみた|歌いました|cover/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  const latinOnly = base
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const queries = [];
  if (base) queries.push(base);
  if (latinOnly && latinOnly.length >= 3 && latinOnly !== base) queries.push(latinOnly);
  return queries;
}

async function resolveViaAudius(queries) {
  for (const q of queries) {
    for (const node of AUDIUS_NODES) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 4500);
        const res = await fetch(
          `${node}/v1/tracks/search?query=${encodeURIComponent(q)}&limit=5&app_name=Musicadox`,
          { signal: ctrl.signal }
        );
        clearTimeout(timer);
        if (!res.ok) continue;
        const json = await res.json();
        const list = Array.isArray(json.data) ? json.data : [];
        const match = list.find((t) => t && t.id && (t.duration || 0) >= 30);
        if (match) {
          return {
            type: 'direct',
            target: `audius_${match.id}`,
            url: `${node}/v1/tracks/${match.id}/stream?app_name=Musicadox`,
            ts: Date.now()
          };
        }
      } catch (_) {}
    }
  }
  return null;
}

async function resolveViaSoundCloud(queries) {
  for (const q of queries) {
    try {
      const info = await Promise.race([
        youtubedl(`scsearch1:${q}`, {
          dumpSingleJson: true,
          noCheckCertificates: true,
          noWarnings: true,
          noPlaylist: true,
          socketTimeout: 10,
          retries: 0,
          format: 'http_mp3_1_0/bestaudio[protocol^=http]/bestaudio'
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('SC_TIMEOUT')), 10000))
      ]);

      const item = info && Array.isArray(info.entries) ? info.entries[0] : info;
      if (item && item.url && item.url.startsWith('http') && !item.url.includes('.m3u8')) {
        return {
          type: 'direct',
          target: item.webpage_url || `scsearch1:${q}`,
          url: item.url,
          ts: Date.now()
        };
      }
      if (item && (item.webpage_url || item.url)) {
        return {
          type: 'temp_file',
          target: item.webpage_url || `scsearch1:${q}`,
          url: null,
          ts: Date.now()
        };
      }
    } catch (_) {}
  }
  return null;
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

    // 1. Intento rápido en YouTube (6s máximo)
    try {
      const info = await Promise.race([
        youtubedl(watchUrl, {
          dumpSingleJson: true,
          noCheckCertificates: true,
          noWarnings: true,
          noPlaylist: true,
          socketTimeout: 6,
          retries: 0,
          extractorArgs: 'youtube:player_client=ios,android',
          format: 'bestaudio[ext=m4a][protocol^=http]/bestaudio[protocol^=http]'
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('YT_TIMEOUT')), 6000))
      ]);
      if (info && info.url && info.url.startsWith('http') && !info.url.includes('.m3u8')) {
        const entry = { type: 'direct', target: watchUrl, url: info.url, ts: Date.now() };
        setBoundedCache(urlCache, videoId, entry);
        return entry;
      }
    } catch (_) {}

    const rawTitle = fallbackTitle || titleCache.get(videoId) || '';
    const queries = buildCleanQueries(rawTitle);

    // 2. Respaldo en SoundCloud con limpieza de kanjis/corchetes
    const scEntry = await resolveViaSoundCloud(queries);
    if (scEntry) {
      setBoundedCache(urlCache, videoId, scEntry);
      return scEntry;
    }

    // 3. Respaldo en Audius (nunca falla por bloqueo de IP)
    const audiusEntry = await resolveViaAudius(queries);
    if (audiusEntry) {
      setBoundedCache(urlCache, videoId, audiusEntry);
      return audiusEntry;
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

async function streamViaTempFile(req, res, target, id) {
  const tmpFile = path.join(os.tmpdir(), `mdx_${id}_${Date.now()}.mp3`);
  try {
    await youtubedl(target, {
      output: tmpFile,
      extractAudio: true,
      audioFormat: 'mp3',
      audioQuality: '0',
      noCheckCertificates: true,
      noWarnings: true,
      noPlaylist: true,
      socketTimeout: 25,
      retries: 1
    });

    if (!fs.existsSync(tmpFile)) throw new Error('No se generó archivo');
    const stat = fs.statSync(tmpFile);
    if (stat.size < 32768) throw new Error('Archivo vacío');

    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Content-Length', stat.size);
    res.setHeader('Accept-Ranges', 'bytes');

    const stream = fs.createReadStream(tmpFile);
    stream.on('close', () => { try { fs.unlinkSync(tmpFile); } catch (_) {} });
    stream.on('error', () => { try { fs.unlinkSync(tmpFile); } catch (_) {} });
    req.on('close', () => { try { stream.destroy(); fs.unlinkSync(tmpFile); } catch (_) {} });
    stream.pipe(res);
  } catch (err) {
    try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (_) {}
    urlCache.delete(id);
    if (!res.headersSent) res.status(404).end();
  }
}

async function pipeAudioResponse(req, res, id, title, isDownload = false) {
  const source = await resolveTargetSource(id, title);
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
          if (!res.writableEnded) res.write(Buffer.from(value));
        }
        if (!res.writableEnded) res.end();
        return;
      }
    } catch (_) {}

    urlCache.delete(id);
    if (!res.headersSent) return res.status(404).end();
  }

  await streamViaTempFile(req, res, source.target, id);
}

app.get('/', (req, res) => {
  res.send('Musicadox Backend v3.3 Triple-Fallback activo');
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
    if (!res.headersSent) res.status(404).end();
  }
});

app.get('/api/download', async (req, res) => {
  const id = req.query.id;
  if (!id) return res.status(400).end();
  try {
    await pipeAudioResponse(req, res, id, req.query.title || '', true);
  } catch (_) {
    if (!res.headersSent) res.status(404).end();
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => console.log(`Musicadox Backend v3.3 Triple-Fallback activo en puerto ${PORT}`));
