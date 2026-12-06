# Lighto Listen — in-browser song recognizer

Lighto's own audio fingerprint matcher. It is written from scratch on the published landmark ("constellation") technique (A. Wang, ISMIR 2003). The repo holds **no audio**, only compact hashes.

## Files
- `listen-core.js`: the pure algorithm. It covers resampling, spectrogram, peaks, hashes, DB encode/decode, offset voting and the decision rule. It works as a UMD module in browsers and Node and has no DOM.
- `lighto-listen.js`: the browser wrapper (`window.LightoListen`). It handles lazy DB loading, live capture from an AudioNode, and the optional AudD fallback. It has no Lighto UI dependency.
- `lighto-listen.bin`: the hash database (LLF2 binary, about 373 KB). It is fetched lazily on the first listen.
- `tools/build-fingerprints.js`: the offline builder. Run `node tools/build-fingerprints.js manifest.json lighto-listen.bin`. It needs ffmpeg, and the audio stays local. The manifest is `[{id,title,artist,file,bpm?,fan?,grid?}]`.

## Use in another app
```html
<script src="listen-core.js"></script>
<script src="lighto-listen.js"></script>
<script>
  await LightoListen.load("lighto-listen.bin");          // optional; identify/listen call it lazily
  const r1 = await LightoListen.identify(float32Mono, 48000);   // any sample rate, 5–15 s
  const r2 = await LightoListen.listen({ context: audioCtx, source: micSourceNode, seconds: 12 });
  if (!r2.match && token) { const r3 = await LightoListen.audd(r2.samples, r2.sampleRate, token); }
</script>
```
**Result** fields:
- `match`: boolean
- `source`: `"local"` or `"audd"`
- `id`, `title`, `artist`
- `score`, `second`, `confidence` (0..1)
- `positionS`: song time at the end of the clip
- `bpm`, `beat0`: song tempo and the first downbeat in seconds
- `dur`
- `endedAt`: a `performance.now()` value
- `appleMusicUrl`, `songLink`: AudD only
- `error`
- `listen()` also returns `samples` and `sampleRate`.

A match needs both of these:
- The best song's offset-aligned votes must be at least `10 + 0.4 × clip seconds`.
- That score must be at least 3× the runner-up song's score.
