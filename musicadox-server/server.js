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
const metaCache = new Map();
const fileReadyCache = new Map(); // Guarda ruta del MP3 generado por 5 min para reutilizar entre stream y descarga

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

// Semáforo estricto (1 conversión ffmpeg a la vez) para nunca saturar los 512MB de RAM de Render
let activeConversion = Promise.resolve();
function runExclusiveTask(fn) {
  const next = activeConversion.then(() => fn(), () => fn());
  activeConversion = next.catch(() => {});
  return next;
}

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

async function resolveSoundCloudBestSync(queries, expectedDuration) {
  for (const q of queries) {
    try {
      const info = await Promise.race([
        youtubedl(`scsearch2:${q}`, {
          dumpSingleJson: true,
          flatPlaylist: true,
          noCheckCertificates: true,
          noWarnings: true,
          socketTimeout: 8,
          retries: 0
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('SC_TIMEOUT')), 8000))
      ]);

      const entries = (info && Array.isArray(info.entries) ? info.entries : info ? [info] : []).filter(
        (e) => e && (e.webpage_url || e.url) && (e.duration || 0) >= 25
      );
      if (!entries.length) continue;

      if (expectedDuration > 15) {
        entries.sort(
          (a, b) =>
            Math.abs((Number(a.duration) || 0) - expectedDuration) -
            Math.abs((Number(b.duration) || 0) - expectedDuration)
        );
      }

      const bestMatch = entries[0];
      const targetUrl = bestMatch.webpage_url || bestMatch.url;
      if (bestMatch.url && bestMatch.url.startsWith('http') && !bestMatch.url.includes('.m3u8')) {
        return { type: 'direct', target: targetUrl, url: bestMatch.url, ts: Date.now() };
      }
      return { type: 'temp_file', target: targetUrl, url: null, ts: Date.now() };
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
    const savedMeta = metaCache.get(videoId) || {};
    const rawTitle = fallbackTitle || savedMeta.title || '';
    const expectedDuration = Number(savedMeta.duration) || 0;

    try {
      const info = await Promise.race([
        youtubedl(watchUrl, {
          dumpSingleJson: true,
          noCheckCertificates: true,
          noWarnings: true,
          noPlaylist: true,
          socketTimeout: 3.5,
          retries: 0,
          extractorArgs: 'youtube:player_client=ios',
          format: 'bestaudio[ext=m4a][protocol^=http]/bestaudio[protocol^=http]'
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('YT_TIMEOUT')), 3500))
      ]);
      if (info && info.url && info.url.startsWith('http') && !info.url.includes('.m3u8')) {
        const entry = { type: 'direct', target: watchUrl, url: info.url, ts: Date.now() };
        setBoundedCache(urlCache, videoId, entry);
        return entry;
      }
    } catch (_) {}

    const queries = buildCleanQueries(rawTitle);
    const scEntry = await resolveSoundCloudBestSync(queries, expectedDuration);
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

async function ensurePreparedMp3(target, id) {
  const existing = fileReadyCache.get(id);
  if (existing && Date.now() - existing.ts < 300000 && fs.existsSync(existing.file)) {
    return existing.file;
  }

  return runExclusiveTask(async () => {
    const doubleCheck = fileReadyCache.get(id);
    if (doubleCheck && Date.now() - doubleCheck.ts < 300000 && fs.existsSync(doubleCheck.file)) {
      return doubleCheck.file;
    }

    // Limpiar archivos viejos para no llenar disco
    for (const [oldId, info] of fileReadyCache.entries()) {
      if (Date.now() - info.ts > 300000 || fileReadyCache.size > 8) {
        try { if (fs.existsSync(info.file)) fs.unlinkSync(info.file); } catch (_) {}
        fileReadyCache.delete(oldId);
      }
    }

    const tmpFile = path.join(os.tmpdir(), `mdx_${id}_${Date.now()}.mp3`);
    await youtubedl(target, {
      output: tmpFile,
      extractAudio: true,
      audioFormat: 'mp3',
      audioQuality: '2',
      noCheckCertificates: true,
      noWarnings: true,
      noPlaylist: true,
      socketTimeout: 25,
      retries: 1
    });

    if (!fs.existsSync(tmpFile)) throw new Error('No se generó archivo');
    const stat = fs.statSync(tmpFile);
    if (stat.size < 32768) {
      try { fs.unlinkSync(tmpFile); } catch (_) {}
      throw new Error('Archivo vacío');
    }

    fileReadyCache.set(id, { file: tmpFile, ts: Date.now() });
    return tmpFile;
  });
}

async function streamViaPreparedFile(req, res, target, id) {
  try {
    const tmpFile = await ensurePreparedMp3(target, id);
    const stat = fs.statSync(tmpFile);
    const total = stat.size;

    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('Accept-Ranges', 'bytes');

    const range = req.headers.range;
    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = parseInt(parts[0], 10) || 0;
      const end = parts[1] ? Math.min(parseInt(parts[1], 10), total - 1) : total - 1;
      res.status(206);
      res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
      res.setHeader('Content-Length', end - start + 1);
      const stream = fs.createReadStream(tmpFile, { start, end });
      req.on('close', () => { try { stream.destroy(); } catch (_) {} });
      return stream.pipe(res);
    }

    res.setHeader('Content-Length', total);
    const stream = fs.createReadStream(tmpFile);
    req.on('close', () => { try { stream.destroy(); } catch (_) {} });
    stream.pipe(res);
  } catch (err) {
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

  await streamViaPreparedFile(req, res, source.target, id);
}

app.get('/', (req, res) => {
  res.send('Musicadox Backend v3.8 Anti-OOM Turbo activo');
});

app.get('/api/search', async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q) return res.json([]);
    const result = await ytSearch(q);
    const videos = (result.videos || []).slice(0, 15).map((v) => {
      setBoundedCache(metaCache, v.videoId, { title: v.title, duration: v.seconds || 0 });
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
app.listen(PORT, '0.0.0.0', () => console.log(`Musicadox Backend v3.8 Anti-OOM Turbo activo en puerto ${PORT}`));
