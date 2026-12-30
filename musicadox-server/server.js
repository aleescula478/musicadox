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
const fileReadyCache = new Map();
const searchResultCache = new Map();

const BROWSER_UA =
  'Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

const AUDIUS_NODES = [
  ['https:/', 'discoveryprovider.audius.co'].join('/'),
  ['https:/', 'discoveryprovider2.audius.co'].join('/'),
  ['https:/', 'discoveryprovider3.audius.co'].join('/')
];

let activeConversion = Promise.resolve();
function runExclusiveTask(fn) {
  const next = activeConversion.then(() => fn(), () => fn());
  activeConversion = next.catch(() => {});
  return next;
}

function setBoundedCache(map, key, value, max = 300) {
  if (map.size >= max) {
    const firstKey = map.keys().next().value;
    map.delete(firstKey);
  }
  map.set(key, value);
}

function buildSearchQueries(raw) {
  const clean = (raw || '')
    .replace(/[【】\[\]()「」『』|•·]/g, ' ')
    .replace(/official|music video|mv|lyric video|lyrics|audio|full|ver\.?|version|歌ってみた|歌いました|cover/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  const latinOnly = clean
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const list = [];
  if (clean) list.push(clean);
  if (latinOnly && latinOnly.length >= 2 && latinOnly !== clean) list.push(latinOnly);
  return list;
}

async function resolveFromYouTubeDirect(videoId) {
  const watchUrl = ['https:/', 'youtube.com', `watch?v=${videoId}`].join('/');
  try {
    const info = await Promise.race([
      youtubedl(watchUrl, {
        dumpSingleJson: true,
        noCheckCertificates: true,
        noWarnings: true,
        noPlaylist: true,
        socketTimeout: 5,
        retries: 0,
        extractorArgs: 'youtube:player_client=tv_embedded,mweb,ios',
        format: 'bestaudio[ext=m4a][protocol^=http]/bestaudio[protocol^=http]'
      }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('YT_TIMEOUT')), 5000))
    ]);
    if (info && info.url && info.url.startsWith('http') && !info.url.includes('.m3u8')) {
      return { type: 'direct', target: watchUrl, url: info.url, ts: Date.now() };
    }
  } catch (_) {}
  return null;
}

async function resolveFromAudiusApi(queries, expectedDuration = 0) {
  for (const q of queries) {
    for (const node of AUDIUS_NODES) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 3500);
        const res = await fetch(
          `${node}/v1/tracks/search?query=${encodeURIComponent(q)}&limit=6&app_name=Musicadox`,
          { signal: ctrl.signal, headers: { 'User-Agent': BROWSER_UA } }
        );
        clearTimeout(timer);
        if (!res.ok) continue;

        const json = await res.json();
        const tracks = (Array.isArray(json.data) ? json.data : []).filter(
          (t) => t && t.id && (t.duration || 0) >= 35
        );
        if (!tracks.length) continue;

        if (expectedDuration > 15) {
          const closeMatch = tracks.find(
            (t) => Math.abs((Number(t.duration) || 0) - expectedDuration) <= 8
          );
          if (closeMatch) {
            return {
              type: 'direct',
              target: `audius_${closeMatch.id}`,
              url: `${node}/v1/tracks/${closeMatch.id}/stream?app_name=Musicadox`,
              ts: Date.now()
            };
          }
        }

        const best = tracks[0];
        return {
          type: 'direct',
          target: `audius_${best.id}`,
          url: `${node}/v1/tracks/${best.id}/stream?app_name=Musicadox`,
          ts: Date.now()
        };
      } catch (_) {}
    }
  }
  return null;
}

async function resolveFromSoundCloud(queries) {
  for (const q of queries) {
    try {
      const info = await Promise.race([
        youtubedl(`scsearch1:${q}`, {
          dumpSingleJson: true,
          noCheckCertificates: true,
          noWarnings: true,
          noPlaylist: true,
          socketTimeout: 9,
          retries: 0,
          format: 'http_mp3_1_0/bestaudio[protocol^=http]/bestaudio'
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('SC_TIMEOUT')), 9000))
      ]);
      const item = info && Array.isArray(info.entries) ? info.entries[0] : info;
      if (!item) continue;
      const targetUrl = item.webpage_url || item.url;
      if (!targetUrl) continue;
      if (item.url && item.url.startsWith('http') && !item.url.includes('.m3u8')) {
        return { type: 'direct', target: targetUrl, url: item.url, ts: Date.now() };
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
    const saved = metaCache.get(videoId) || {};
    const rawTitle = fallbackTitle || saved.title || '';
    const expectedDuration = Number(saved.duration) || 0;
    const queries = buildSearchQueries(rawTitle);

    const yt = await resolveFromYouTubeDirect(videoId);
    if (yt) {
      setBoundedCache(urlCache, videoId, yt);
      return yt;
    }

    const audius = await resolveFromAudiusApi(queries, expectedDuration);
    if (audius) {
      setBoundedCache(urlCache, videoId, audius);
      return audius;
    }

    const sc = await resolveFromSoundCloud(queries);
    if (sc) {
      setBoundedCache(urlCache, videoId, sc);
      return sc;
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

    for (const [oldId, info] of fileReadyCache.entries()) {
      if (Date.now() - info.ts > 300000 || fileReadyCache.size > 6) {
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
        if (!upstream.headers.get('content-type')) {
          res.setHeader('Content-Type', 'audio/mpeg');
        }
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
  res.send('Musicadox Backend v5.2 Search-Unbound activo');
});

app.get('/api/search', async (req, res) => {
  try {
    const q = (req.query.q || '').trim();
    if (!q) return res.json([]);

    const cacheKey = q.toLowerCase();
    const cached = searchResultCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < 900000) {
      return res.json(cached.videos);
    }

    let videos = [];
    try {
      const result = await ytSearch(q);
      videos = (result.videos || []).slice(0, 30).map((v) => {
        setBoundedCache(metaCache, v.videoId, { title: v.title, duration: v.seconds || 0 });
        return {
          id: v.videoId,
          title: v.title,
          artist: v.author?.name || 'YouTube',
          duration: v.seconds || 0,
          coverUrl: v.thumbnail
        };
      });
    } catch (_) {}

    if (videos.length === 0) {
      const raw = await youtubedl(`ytsearch20:${q}`, {
        dumpSingleJson: true,
        flatPlaylist: true,
        noCheckCertificates: true,
        noWarnings: true,
        socketTimeout: 12
      });
      const entries = raw && Array.isArray(raw.entries) ? raw.entries : [];
      videos = entries
        .filter((e) => e && e.id && e.title)
        .map((e) => {
          setBoundedCache(metaCache, e.id, { title: e.title, duration: Number(e.duration) || 0 });
          return {
            id: e.id,
            title: e.title,
            artist: e.uploader || e.channel || 'YouTube',
            duration: Number(e.duration) || 0,
            coverUrl: e.thumbnail || `https://ytimg.com{e.id}/hqdefault.jpg`
          };
        });
    }

    if (videos.length > 0) {
      setBoundedCache(searchResultCache, cacheKey, { videos, ts: Date.now() }, 150);
    }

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
app.listen(PORT, '0.0.0.0', () => console.log(`Musicadox Backend v5.2 Search-Unbound activo en puerto ${PORT}`));
