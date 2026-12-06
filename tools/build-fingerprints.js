#!/usr/bin/env node
/* Build lighto-listen.bin from local reference audio (audio stays OFF the repo; only hashes are written).
 * usage: node tools/build-fingerprints.js manifest.json out.bin
 * manifest: [{ "id", "title", "artist", "file", "bpm"?, "fan"?, "grid"? }]  (needs ffmpeg) */
const fs = require("fs"), path = require("path"), { execFileSync } = require("child_process");
const L = require(path.join(__dirname, "..", "listen-core.js"));

function decode8k(file) {
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-ac", "1", "-ar", String(L.SR), "-f", "f32le", "-"], { maxBuffer: 1 << 30 });
  return new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length));
}
// Beat grid: onset envelope, constant-tempo comb search near the hint, downbeat = strongest low-band phase.
function beatGrid(x, bpmHint) {
  const sp = L._spec(x), S = sp.S, T = sp.T, B = sp.B, fps = 1 / L.FRAME_S;
  const on = new Float32Array(T), lo = new Float32Array(T);
  for (let t = 1; t < T; t++) { let a = 0, b = 0; for (let f = 0; f < B; f++) { const d = S[t * B + f] - S[(t - 1) * B + f]; if (d > 0) { a += d; if (f < 30) b += d; } } on[t] = a; lo[t] = b; }
  const norm = (v) => { let m = 0; for (const q of v) m += q; m /= v.length || 1; return v.map((q) => Math.max(0, q - m)); };
  const O = norm(on), LO = norm(lo);
  const at = (v, t) => { const i = Math.floor(t), fr = t - i; return i >= 0 && i + 1 < v.length ? v[i] * (1 - fr) + v[i + 1] * fr : 0; };
  const lo0 = bpmHint ? bpmHint * 0.96 : 70, hi0 = bpmHint ? bpmHint * 1.04 : 180;
  let best = { sc: -1 };
  const search = (a, b, step) => { for (let bpm = a; bpm <= b; bpm += step) { const P = (60 / bpm) * fps; for (let ph = 0; ph < P; ph += 0.25) { let sc = 0, n = 0; for (let t = ph; t < T; t += P) { sc += at(O, t); n++; } sc /= n; if (sc > best.sc) best = { sc, bpm, ph }; } } };
  search(lo0, hi0, 0.05); const c = best.bpm; search(c - 0.06, c + 0.06, 0.005);
  const P = (60 / best.bpm) * fps, bars = [0, 0, 0, 0];
  for (let k = 0, t = best.ph; t < T; t += P, k++) bars[k % 4] += at(LO, t);
  const down = bars.indexOf(Math.max(...bars));
  return { bpm: Math.round(best.bpm * 100) / 100, beat0: Math.round(((best.ph + down * P) * L.FRAME_S + 1024 / 2 / L.SR) * 1000) / 1000 }; // + half window: frame index -> onset time
}

const [manifestPath, outPath] = process.argv.slice(2);
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
const songs = [], entries = [];
manifest.forEach((m, si) => {
  const x = decode8k(m.file), fp = L.fingerprint(x, m.fan || 3);
  const grid = m.grid === false ? null : beatGrid(x, m.bpm);
  songs.push({ id: m.id, title: m.title, artist: m.artist, dur: Math.round(x.length / L.SR), bpm: grid ? grid.bpm : m.bpm || 0, beat0: grid ? grid.beat0 : null });
  fp.hashes.forEach((e) => entries.push([e[0], e[1], si]));
  console.log(m.id + ": " + (x.length / L.SR).toFixed(0) + "s peaks/s=" + (fp.peaks / (x.length / L.SR)).toFixed(1) + " hashes=" + fp.hashes.length + (grid ? " bpm=" + grid.bpm + " downbeat0=" + grid.beat0 + "s" : ""));
});
const bin = L.encodeDb(songs, entries);
fs.writeFileSync(outPath, bin);
console.log("wrote " + outPath + ": " + entries.length + " hashes, " + (bin.length / 1024).toFixed(0) + " KB");
