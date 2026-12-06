/* Lighto Listen — standalone song recognizer for the browser (no Lighto UI dependency).
 * Needs listen-core.js loaded first (window.LightoListenCore). Reusable by other apps (e.g. TR-808 PWA).
 *
 * API (all on window.LightoListen):
 *   load(url?)                       -> Promise<{ songs:[{id,title,artist,dur,bpm,beat0}], hashes }>
 *                                       Lazy-fetches the hash DB (default: "lighto-listen.bin" next to this script). Cached.
 *   identify(samples, sampleRate, endedAtMs?) -> Promise<Result>   samples: Float32Array mono PCM (any rate; 5–15 s works best)
 *   identifyBuffer(audioBuffer)      -> Promise<Result>   (uses channel 0)
 *   listen({ context, source, seconds=12, minSeconds=5, stepSeconds=2.5, onProgress(sec, total) })
 *                                    -> Promise<Result & { samples, sampleRate }>
 *        Taps `source` (any AudioNode, e.g. a MediaStreamSource) with a muted ScriptProcessor, tries a match every
 *        stepSeconds after minSeconds, returns early on a confident match. cancel() stops it (resolves no-match).
 *   audd(samples, sampleRate, token, { returnApple=true })
 *                                    -> Promise<Result>   Optional cloud fallback: sends a 16 kHz WAV of the clip to
 *        api.audd.io with the CALLER's token (never bundled). Result.source = "audd", may include appleMusicUrl.
 *   appleMusicUrl(title, artist)     -> string (search link; free, no sign-in)
 *
 * Result: { match:boolean, source:"local"|"audd", id?, title?, artist?, score?, second?, confidence? (0..1),
 *           positionS? (song time at the END of the clip), bpm?, beat0? (first downbeat, s), dur?, endedAt (performance.now()),
 *           appleMusicUrl?, songLink?, error? }
 */
(function () {
  "use strict";
  const core = () => window.LightoListenCore;
  const here = (document.currentScript && document.currentScript.src) || location.href;
  let dbP = null, db = null, cancelFn = null;

  function load(url) {
    if (dbP) return dbP;
    const u = url || new URL("lighto-listen.bin?v=30", here).href;
    dbP = fetch(u).then((r) => { if (!r.ok) throw new Error("fingerprint DB " + r.status); return r.arrayBuffer(); })
      .then((ab) => { db = core().decodeDb(new Uint8Array(ab)); return { songs: db.meta.songs, hashes: db.count }; })
      .catch((e) => { dbP = null; throw e; });
    return dbP;
  }

  function resultFrom(r, d, endedAt) {
    const C = core();
    if (!d) return { match: false, source: "local", score: r.top ? r.top.score : 0, second: r.second, endedAt };
    const s = db.meta.songs[d.song];
    return { match: true, source: "local", id: s.id, title: s.title, artist: s.artist, score: d.score, second: r.second,
      confidence: Math.min(1, d.score / C.minScore(r.frames) / 3), positionS: r.posEndS, bpm: s.bpm, beat0: s.beat0, dur: s.dur, endedAt };
  }
  async function identify(samples, sampleRate, endedAtMs) {
    await load();
    const C = core(), endedAt = endedAtMs || performance.now();
    const x = C.resample(samples, sampleRate), fp = C.fingerprint(x, 10), r = C.match(db, fp.hashes, fp.frames);
    r.frames = fp.frames;
    r.posEndS = r.posStartS + samples.length / sampleRate;
    return resultFrom(r, C.decide(r, fp.frames), endedAt);
  }
  const identifyBuffer = (ab) => identify(ab.getChannelData(0), ab.sampleRate);

  function listen(opts) {
    const o = Object.assign({ seconds: 12, minSeconds: 5, stepSeconds: 2.5 }, opts || {});
    const ctx = o.context, src = o.source;
    if (!ctx || !src) return Promise.reject(new Error("listen needs { context, source }"));
    return load().then(() => new Promise((resolve) => {
      const sr = ctx.sampleRate, max = Math.round(o.seconds * sr), buf = new Float32Array(max);
      let n = 0, nextTry = o.minSeconds, done = false, busy = false;
      const sp = ctx.createScriptProcessor(4096, 1, 1), mute = ctx.createGain(); mute.gain.value = 0;
      src.connect(sp); sp.connect(mute); mute.connect(ctx.destination);
      const finish = (res) => { if (done) return; done = true; cancelFn = null; try { src.disconnect(sp); } catch (_) {} try { sp.disconnect(); mute.disconnect(); } catch (_) {}
        res.samples = buf.slice(0, n); res.sampleRate = sr; resolve(res); };
      cancelFn = () => finish({ match: false, source: "local", cancelled: true, endedAt: performance.now() });
      sp.onaudioprocess = (e) => {
        if (done) return;
        const inp = e.inputBuffer.getChannelData(0), k = Math.min(inp.length, max - n);
        buf.set(inp.subarray(0, k), n); n += k;
        const sec = n / sr; if (o.onProgress) try { o.onProgress(sec, o.seconds); } catch (_) {}
        if (!busy && (sec >= nextTry || n >= max)) {
          busy = true; nextTry = sec + o.stepSeconds;
          identify(buf.subarray(0, n), sr, performance.now()).then((res) => { busy = false; if (res.match || n >= max) finish(res); });
        }
      };
    }));
  }
  function cancel() { if (cancelFn) cancelFn(); }

  function wav16k(samples, sampleRate) {
    const x = core().resample(samples, sampleRate, 16000), b = new ArrayBuffer(44 + x.length * 2), v = new DataView(b);
    const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
    w(0, "RIFF"); v.setUint32(4, 36 + x.length * 2, true); w(8, "WAVEfmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 16000, true); v.setUint32(28, 32000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, x.length * 2, true);
    for (let i = 0; i < x.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x[i])) * 32767, true);
    return new Blob([b], { type: "audio/wav" });
  }
  async function audd(samples, sampleRate, token, opts) {
    const endedAt = performance.now();
    if (!token) return { match: false, source: "audd", error: "no-token", endedAt };
    const tail = samples.length > sampleRate * 12 ? samples.subarray(samples.length - sampleRate * 12) : samples;
    const fd = new FormData(); fd.append("api_token", token); fd.append("file", wav16k(tail, sampleRate), "clip.wav");
    if (!opts || opts.returnApple !== false) fd.append("return", "apple_music");
    let data;
    try { data = await (await fetch("https://api.audd.io/", { method: "POST", body: fd })).json(); }
    catch (e) { return { match: false, source: "audd", error: "network", endedAt }; }
    if (data && data.status === "success" && data.result) {
      const r = data.result, am = r.apple_music && r.apple_music.url;
      return { match: true, source: "audd", title: r.title, artist: r.artist, appleMusicUrl: am || null, songLink: r.song_link || null, endedAt };
    }
    if (data && data.status === "success") return { match: false, source: "audd", endedAt };
    return { match: false, source: "audd", error: "audd-" + (data && data.error && data.error.error_code), endedAt };
  }
  const appleMusicUrl = (title, artist) => "https://music.apple.com/us/search?term=" + encodeURIComponent((title + " " + (artist || "")).trim());

  window.LightoListen = { load, identify, identifyBuffer, listen, cancel, audd, appleMusicUrl, songs: () => (db ? db.meta.songs : []) };
})();
