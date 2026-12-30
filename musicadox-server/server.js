app.get('/api/debug', async (req, res) => {
  const id = req.query.id || 'pgXp-QyWVho';
  const title = req.query.title || 'Ado RuLe';
  const report = { id, title, mirror: null, ytdlpError: null, scError: null };

  try {
    const m = await resolveViaOpenMirrors(id);
    report.mirror = m ? { ok: true, urlPrefix: m.url.slice(0, 60) } : { ok: false };
  } catch (e) {
    report.mirror = { ok: false, err: String(e.message || e) };
  }

  try {
    const watchUrl = ['https:/', 'youtube.com', `watch?v=${id}`].join('/');
    const info = await youtubedl(watchUrl, {
      dumpSingleJson: true,
      noCheckCertificates: true,
      noWarnings: true,
      extractorArgs: 'youtube:player_client=ios,android'
    });
    report.ytdlpOk = Boolean(info && info.url);
  } catch (e) {
    report.ytdlpError = String(e.stderr || e.message || e).slice(0, 400);
  }

  try {
    const sc = await youtubedl(`scsearch1:${normalizeSearchTitle(title)}`, {
      dumpSingleJson: true,
      noCheckCertificates: true,
      noWarnings: true
    });
    report.scOk = Boolean(sc && (sc.url || (sc.entries && sc.entries.length)));
  } catch (e) {
    report.scError = String(e.stderr || e.message || e).slice(0, 400);
  }

  res.json(report);
});
