/* Lighto Listen — fingerprint core (shared by the browser and the offline Node builder).
 * Our own implementation of the published landmark ("constellation") technique (A. Wang, ISMIR 2003):
 * log-magnitude spectrogram -> local-maximum peaks -> pairs of peaks hashed as (f1, df, dt) ->
 * matching by voting on a consistent time offset. No audio is stored, only these hashes. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.LightoListenCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";
  const SR = 8000, N = 1024, HOP = 256, F_LO = 6, F_HI = 480;
  const NT = 10, NF = 16;          // peak neighbourhood: +-10 frames (0.32 s), +-16 bins (125 Hz)
  const MAX_PER_FRAME = 3, MIN_DB_OVER = 8;
  const DT_MAX = 63, DF_MAX = 127;
  const FRAME_S = HOP / SR;

  // ---- radix-2 FFT (in place) ----
  const cosT = new Float64Array(N / 2), sinT = new Float64Array(N / 2), win = new Float64Array(N);
  for (let i = 0; i < N / 2; i++) { cosT[i] = Math.cos((2 * Math.PI * i) / N); sinT[i] = Math.sin((2 * Math.PI * i) / N); }
  for (let i = 0; i < N; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const rev = new Uint32Array(N);
  for (let i = 0, bits = Math.log2(N); i < N; i++) { let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); rev[i] = r; }
  function fft(re, im) {
    for (let i = 0; i < N; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= N; size <<= 1) {
      const half = size >> 1, step = N / size;
      for (let i = 0; i < N; i += size) for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = i + j, b = a + half, tr = re[b] * cosT[k] + im[b] * sinT[k], ti = im[b] * cosT[k] - re[b] * sinT[k];
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
      }
    }
  }

  // ---- resample any rate -> 8 kHz (windowed-sinc low-pass + fractional read) ----
  function resample(x, srIn, srOut) {
    srOut = srOut || SR;
    if (srIn === srOut) return Float32Array.from(x);
    const ratio = srIn / srOut, cut = 0.45 / ratio, taps = 32; // half-width in input samples * ratio
    const hw = Math.ceil(taps * ratio / 2), out = new Float32Array(Math.floor(x.length / ratio));
    for (let n = 0; n < out.length; n++) {
      const c = n * ratio, i0 = Math.floor(c);
      let s = 0, ws = 0;
      for (let i = i0 - hw; i <= i0 + hw; i++) {
        if (i < 0 || i >= x.length) continue;
        const d = i - c, wnd = 0.5 + 0.5 * Math.cos((Math.PI * d) / (hw + 1));
        const k = d === 0 ? 2 * cut : Math.sin(2 * Math.PI * cut * d) / (Math.PI * d);
        s += x[i] * k * wnd; ws += k * wnd;
      }
      out[n] = ws ? s / ws : 0;
    }
    return out;
  }

  // ---- spectrogram (dB) ----
  function spectrogram(x) {
    const T = Math.max(0, Math.floor((x.length - N) / HOP) + 1), B = F_HI - F_LO;
    const S = new Float32Array(T * B), loud = new Float32Array(T);
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let t = 0; t < T; t++) {
      const o = t * HOP; let e = 0;
      for (let i = 0; i < N; i++) { const v = x[o + i]; re[i] = v * win[i]; im[i] = 0; e += v * v; }
      loud[t] = 10 * Math.log10(e / N + 1e-12);
      fft(re, im);
      for (let f = 0; f < B; f++) { const k = f + F_LO; S[t * B + f] = 10 * Math.log10(re[k] * re[k] + im[k] * im[k] + 1e-10); }
    }
    return { S, T, B, loud };
  }

  // ---- peaks: local maxima in a (2NT+1)x(2NF+1) box, above the frame mean, capped per frame ----
  function peaks(spec) {
    const { S, T, B, loud } = spec, M1 = new Float32Array(T * B), M2 = new Float32Array(T * B);
    for (let t = 0; t < T; t++) for (let f = 0; f < B; f++) { let m = -1e9; const a = Math.max(0, f - NF), b = Math.min(B - 1, f + NF); for (let g = a; g <= b; g++) { const v = S[t * B + g]; if (v > m) m = v; } M1[t * B + f] = m; }
    for (let t = 0; t < T; t++) { const a = Math.max(0, t - NT), b = Math.min(T - 1, t + NT); for (let f = 0; f < B; f++) { let m = -1e9; for (let u = a; u <= b; u++) { const v = M1[u * B + f]; if (v > m) m = v; } M2[t * B + f] = m; } }
    const out = [];
    for (let t = 0; t < T; t++) {
      if (loud[t] < -70) continue; // silence
      let mean = 0; for (let f = 0; f < B; f++) mean += S[t * B + f]; mean /= B;
      const cand = [];
      for (let f = 0; f < B; f++) { const v = S[t * B + f]; if (v === M2[t * B + f] && v > mean + MIN_DB_OVER) cand.push([f + F_LO, v - mean]); }
      cand.sort((p, q) => q[1] - p[1]);
      for (let i = 0; i < Math.min(MAX_PER_FRAME, cand.length); i++) out.push({ t, f: cand[i][0], s: cand[i][1] });
    }
    return out;
  }

  // ---- hashes: pair each anchor with its nearest `fan` targets in the zone ahead ----
  function hashes(pk, fan) {
    const out = []; // [hash, t]
    for (let i = 0; i < pk.length; i++) {
      const a = pk[i]; let n = 0;
      for (let j = i + 1; j < pk.length && n < fan; j++) {
        const b = pk[j], dt = b.t - a.t; if (dt < 1) continue; if (dt > DT_MAX) break;
        const df = b.f - a.f; if (df < -DF_MAX || df > DF_MAX) continue;
        out.push([((a.f & 511) << 14) | ((df + 128) << 6) | dt, a.t]); n++;
      }
    }
    return out;
  }
  function fingerprint(x8k, fan) { const sp = spectrogram(x8k); const pk = peaks(sp); return { hashes: hashes(pk, fan || 3), peaks: pk.length, frames: sp.T }; }

  // ---- database (binary, compact): "LLF2" | u32 metaLen | meta JSON | per song: u32 n, n varint hash-deltas (sorted), n u16 frames ----
  function encodeDb(songs, entries) {
    const meta = new TextEncoder().encode(JSON.stringify({ v: 2, sr: SR, hop: HOP, songs }));
    const parts = [];
    songs.forEach((_, si) => {
      const e = entries.filter((x) => x[2] === si).sort((p, q) => p[0] - q[0] || p[1] - q[1]);
      const vb = []; let prev = 0;
      for (const x of e) { let d = x[0] - prev; prev = x[0]; while (d >= 128) { vb.push((d & 127) | 128); d >>>= 7; } vb.push(d); }
      const head = new Uint8Array(4); new DataView(head.buffer).setUint32(0, e.length, true);
      const tb = new Uint8Array(e.length * 2), tv = new DataView(tb.buffer); e.forEach((x, i) => tv.setUint16(i * 2, Math.min(65535, x[1]), true));
      parts.push(head, Uint8Array.from(vb), tb);
    });
    const len = 8 + meta.length + parts.reduce((a, p) => a + p.length, 0), out = new Uint8Array(len), dv = new DataView(out.buffer);
    out.set([76, 76, 70, 50], 0); dv.setUint32(4, meta.length, true); out.set(meta, 8);
    let o = 8 + meta.length; for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  function decodeDb(ab) {
    const u8 = ab instanceof Uint8Array ? ab : new Uint8Array(ab), dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
    if (String.fromCharCode(u8[0], u8[1], u8[2], u8[3]) !== "LLF2") throw new Error("bad fingerprint file");
    const ml = dv.getUint32(4, true), meta = JSON.parse(new TextDecoder().decode(u8.subarray(8, 8 + ml)));
    let o = 8 + ml, count = 0; const map = new Map();
    for (let si = 0; si < meta.songs.length; si++) {
      const n = dv.getUint32(o, true); o += 4; const hs = new Uint32Array(n); let prev = 0;
      for (let i = 0; i < n; i++) { let d = 0, sh = 0, c; do { c = u8[o++]; d += (c & 127) * Math.pow(2, sh); sh += 7; } while (c & 128); prev += d; hs[i] = prev; }
      for (let i = 0; i < n; i++) { const t = dv.getUint16(o + i * 2, true); let arr = map.get(hs[i]); if (!arr) { arr = []; map.set(hs[i], arr); } arr.push(si, t); }
      o += n * 2; count += n;
    }
    return { meta, map, count };
  }

  // ---- match: vote on (song, tRef - tQuery); score = best offset bin +-1 ----
  function match(db, qHashes, qFrames) {
    const votes = new Map();
    for (const [h, tq] of qHashes) {
      const arr = db.map.get(h); if (!arr) continue;
      for (let i = 0; i < arr.length; i += 2) { const key = arr[i] * 100000 + (arr[i + 1] - tq + 50000); votes.set(key, (votes.get(key) || 0) + 1); }
    }
    const best = new Map(); // song -> {score, off}
    for (const [key, c] of votes) {
      const s = Math.floor(key / 100000), off = (key % 100000) - 50000;
      const sc = c + (votes.get(key - 1) || 0) + (votes.get(key + 1) || 0);
      const b = best.get(s); if (!b || sc > b.score) best.set(s, { song: s, score: sc, off });
    }
    const ranked = [...best.values()].sort((a, b) => b.score - a.score);
    const top = ranked[0] || null, second = ranked[1] ? ranked[1].score : 0;
    const posStartS = top ? top.off * FRAME_S : 0; // song time at the first sample of the query
    return { top, second, ranked, posStartS, posEndS: top ? posStartS + (Math.max(1, qFrames || 1) - 1) * FRAME_S + N / SR : 0 };
  }
  // Confident-match rule, tuned on the box (clean / quiet / noisy / phone-EQ clips of every library song + non-library
  // tracks + noise): the best song's aligned-offset votes must clear a floor that grows slowly with clip length,
  // and beat the runner-up song by 3x.
  const MIN_RATIO = 3;
  const minScore = (frames) => 10 + 0.4 * ((frames || 250) * FRAME_S);
  function decide(r, frames) {
    if (!r.top) return null;
    const ok = r.top.score >= minScore(frames) && r.top.score >= MIN_RATIO * Math.max(2, r.second);
    return ok ? r.top : null;
  }
  return { SR, HOP, FRAME_S, minScore, resample, fingerprint, encodeDb, decodeDb, match, decide, _peaks: peaks, _spec: spectrogram, _hashes: hashes };
});
