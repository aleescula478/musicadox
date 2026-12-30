const INNERTUBE_CLIENTS = [
  {
    name: 'IOS',
    url: ['https:/', 'youtube.com', 'youtubei', 'v1', 'player?prettyPrint=false'].join('/'),
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'com.google.ios.youtube/19.29.1 (iPhone16,2; U; CPU iOS 17_5_1 like Mac OS X;)',
      'X-YouTube-Client-Name': '5',
      'X-YouTube-Client-Version': '19.29.1'
    },
    context: {
      client: {
        clientName: 'IOS',
        clientVersion: '19.29.1',
        deviceMake: 'Apple',
        deviceModel: 'iPhone16,2',
        osName: 'iPhone',
        osVersion: '17.5.1',
        hl: 'es',
        gl: 'MX'
      }
    }
  },
  {
    name: 'ANDROID_VR',
    url: ['https:/', 'youtube.com', 'youtubei', 'v1', 'player?prettyPrint=false'].join('/'),
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'com.google.android.apps.youtube.vr.oculus/1.56.21 (Linux; U; Android 12L; Quest 3 Build/SQ3A.220605.009.A1) gzip',
      'X-YouTube-Client-Name': '28',
      'X-YouTube-Client-Version': '1.56.21'
    },
    context: {
      client: {
        clientName: 'ANDROID_VR',
        clientVersion: '1.56.21',
        deviceMake: 'Oculus',
        deviceModel: 'Quest 3',
        androidSdkVersion: 32,
        osName: 'Android',
        osVersion: '12L',
        hl: 'es',
        gl: 'MX'
      }
    }
  }
];

async function resolveViaInnerTube(videoId) {
  for (const cfg of INNERTUBE_CLIENTS) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);

      const res = await fetch(cfg.url, {
        method: 'POST',
        signal: ctrl.signal,
        headers: cfg.headers,
        body: JSON.stringify({
          context: cfg.context,
          videoId,
          contentCheckOk: true,
          racyCheckOk: true
        })
      });
      clearTimeout(timer);

      if (!res.ok) continue;
      const data = await res.json();

      const streamingData = data && data.streamingData;
      if (!streamingData) continue;

      const adaptive = Array.isArray(streamingData.adaptiveFormats) ? streamingData.adaptiveFormats : [];
      const audioFormats = adaptive
        .filter((f) => f && f.url && f.mimeType && f.mimeType.startsWith('audio/'))
        .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));

      // Priorizar audio/mp4 (M4A) por compatibilidad universal con Android e iOS
      const best =
        audioFormats.find((f) => f.mimeType.includes('audio/mp4')) ||
        audioFormats[0];

      if (best && best.url && best.url.startsWith('http')) {
        return {
          url: best.url,
          userAgent: cfg.headers['User-Agent']
        };
      }
    } catch (_) {}
  }
  return null;
}

module.exports = {
  resolveViaInnerTube
};
