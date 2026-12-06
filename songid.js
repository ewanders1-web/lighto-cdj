/* Lighto v29 — Song ID + per-song presets.
 * Recognition route that works from a web page: a recognizer API (AudD) with the user's OWN token,
 * pasted into Settings and kept only in localStorage. No token = no network call; the sheet falls back to
 * (a) the Shazam handoff (Control Center "Recognize Music" -> paste share text, or an iOS Shortcut that
 * opens Lighto with ?song=Title - Artist) and (b) a searchable preset picker.
 * Presets only re-style Lighto (mode / sub-mode / theme / sens / scale / BPM hint). Beats always come from the real mic. */
(function () {
  "use strict";
  const C = window.LightoCore;
  if (!C) return;

  const TOKEN_KEY = "lighto-audd-token";
  const USER_KEY = "lighto-song-presets";
  const AUDD_URL = "https://api.audd.io/";
  const REC_MS = 8000;

  // bpm = hint only (used for spin/drift speed when no real BPM is detected yet; never creates beats).
  const PRESETS = [
    { title: "Wagging Tongue", artist: "Depeche Mode", bpm: 99, mode: "afterglow", theme: "afterglow", sens: 2.6, scale: 1.3, note: "Afterglow: violet bass ribbons, cyan chime streaks, white snare flashes" },
    { title: "Enjoy the Silence", artist: "Depeche Mode", bpm: 113, mode: "afterglow", theme: "afterglow", sens: 2.4, scale: 1.2, note: "Afterglow, a touch calmer" },
    { title: "Right Here, Right Now", artist: "Fatboy Slim", bpm: 123, mode: "bigbeat", theme: "serato", sens: 2.6, scale: 1.3, note: "Big Beat: loop ring, acid worm, build + drop" },
    { title: "Harder, Better, Faster, Stronger", artist: "Daft Punk", bpm: 123, mode: "hyperspace", theme: "neon", sens: 2.6, scale: 1.3, note: "Hyperspace, neon" },
    { title: "Losing It", artist: "Fisher", bpm: 125, mode: "warp", theme: "neon", sens: 2.8, scale: 1.3, note: "Warp, neon (tech house)" },
    { title: "Firestarter", artist: "The Prodigy", bpm: 140, mode: "pulsar", sub: "supernova", theme: "fire", sens: 2.4, scale: 1.4, note: "Pulsar Supernova, fire" },
    { title: "Teardrop", artist: "Massive Attack", bpm: 77, mode: "blackhole", theme: "ice", sens: 3.2, scale: 1.2, note: "Black Hole, ice (slow + heavy)" },
    { title: "Nightcall", artist: "Kavinsky", bpm: 91, mode: "sonar", theme: "neon", sens: 2.8, scale: 1.3, note: "Sonar, neon" },
    { title: "Serato iOS set", artist: "Skratch Bastid", bpm: 90, mode: "skratchbastid", theme: "serato", sens: 2.6, scale: 1.3, note: "Skratch Bastid mode", aliases: "skratch bastid scratch" },
  ];

  // Generic fallback: map by detected BPM (+ loudness for Sens). Used when a song is known but has no preset.
  const GENERIC = [
    { max: 85, name: "Slow & heavy", mode: "blackhole", theme: "ice" },
    { max: 105, name: "Mid-tempo", mode: "afterglow", theme: "afterglow" },
    { max: 118, name: "Groove", mode: "pulsar", sub: "twin", theme: "neon" },
    { max: 132, name: "House / tech house", mode: "warp", theme: "neon" },
    { max: 155, name: "Fast", mode: "hyperspace", theme: "fire" },
    { max: 999, name: "Very fast", mode: "strobe", theme: "neon" },
  ];

  // ---------- helpers ----------
  const norm = (s) => String(s || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
  const toks = (s) => norm(s).split(" ").filter(Boolean);
  function loadUser() { try { const a = JSON.parse(localStorage.getItem(USER_KEY) || "[]"); return Array.isArray(a) ? a : []; } catch (_) { return []; } }
  function saveUser(a) { try { localStorage.setItem(USER_KEY, JSON.stringify(a.slice(-60))); } catch (_) {} }
  const allPresets = () => loadUser().map((p) => Object.assign({ user: true }, p)).concat(PRESETS);
  const hay = (p) => norm(p.title + " " + p.artist + " " + (p.aliases || ""));
  function getToken() { try { return (localStorage.getItem(TOKEN_KEY) || "").trim(); } catch (_) { return ""; } }

  // Shazam share text: "I used Shazam to discover Title by Artist. https://shz.am/..." -> "Title Artist"
  function parseFreeText(q) {
    const m = /discover\s+(.+?)\s+by\s+(.+?)(?:\.\s|\.$|\s+https?:|$)/i.exec(q || "");
    if (m) return { title: m[1].trim(), artist: m[2].trim() };
    const d = /^(.+?)\s+(?:-|–|—|by)\s+(.+)$/i.exec((q || "").trim());
    if (d) return { title: d[1].trim(), artist: d[2].trim() };
    return null;
  }
  // Best preset for a known song: title tokens must all appear in the query and the artist must overlap.
  function matchPreset(title, artist) {
    const q = new Set(toks(title + " " + artist));
    let best = null, bestScore = 0;
    for (const p of allPresets()) {
      const tt = toks(p.title); if (!tt.length) continue;
      const tHit = tt.filter((t) => q.has(t)).length / tt.length;
      const at = toks(p.artist), aHit = at.length ? at.filter((t) => q.has(t)).length / at.length : 0;
      const sc = tHit === 1 ? 1 + aHit + (p.user ? 0.1 : 0) : 0;
      if (tHit === 1 && (aHit > 0 || tt.length >= 3) && sc > bestScore) { best = p; bestScore = sc; }
    }
    return best;
  }

  // ---------- UI ----------
  const display = document.getElementById("display");
  const idBtn = document.getElementById("idBtn");
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };

  const toast = el("div", "song-toast"); toast.setAttribute("aria-live", "polite");
  const tTitle = el("div", "st-title"), tSub = el("div", "st-sub"); toast.append(tTitle, tSub); display.appendChild(toast);
  let toastTimer = 0;
  function showToast(title, sub, ms) {
    tTitle.textContent = title; tSub.textContent = sub || ""; toast.classList.add("show");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.classList.remove("show"), ms || 4500);
  }

  const sheet = el("div", "song-sheet"); sheet.hidden = true; sheet.setAttribute("role", "dialog"); sheet.setAttribute("aria-label", "Song ID");
  const head = el("div", "ss-head"); head.append(el("strong", null, "♪ Song ID"));
  const closeBtn = el("button", "ss-x", "×"); closeBtn.type = "button"; closeBtn.setAttribute("aria-label", "Close"); head.appendChild(closeBtn);
  const nowEl = el("div", "ss-now", "No song selected");
  const listenBtn = el("button", "ss-listen", "🎙 Listen & ID (8 s)"); listenBtn.type = "button";
  const msg = el("div", "ss-msg", "");
  const search = el("input", "ss-search"); search.type = "search"; search.placeholder = "Search songs, or paste Shazam share text…"; search.setAttribute("aria-label", "Search songs"); search.autocomplete = "off"; search.autocapitalize = "off";
  const list = el("div", "ss-list");
  const saveBtn = el("button", "ss-save", "★ Save current look for this song"); saveBtn.type = "button";

  const dShz = el("details", "ss-det"); dShz.append(el("summary", null, "Use Shazam (works now, no token)"));
  const shzBody = el("div", "ss-body");
  shzBody.innerHTML = "<p><b>Quick:</b> swipe into Control Center → <b>Recognize Music</b> (or open Shazam), then tap the result → Share → copy. Paste it in the search box above — Lighto reads “discover <i>Title</i> by <i>Artist</i>” and applies that song’s look.</p>" +
    "<p><b>One tap with a Shortcut:</b> make a Shortcut: <i>Recognize Music</i> → <i>URL Encode</i> (Title + Artist) → <i>Open URLs</i> with the link below. Lighto opens already styled for the song.</p>";
  const shortcutUrl = location.origin + location.pathname + "?song=";
  const urlRow = el("div", "ss-urlrow"); const urlTxt = el("code", null, shortcutUrl + "‹Title Artist›");
  const copyUrl = el("button", "ss-mini", "Copy"); copyUrl.type = "button"; urlRow.append(urlTxt, copyUrl); shzBody.appendChild(urlRow);
  shzBody.appendChild(el("p", "ss-fine", "ShazamKit is native-only (no web SDK) and Shazam has no public web API or URL scheme, so Lighto can’t listen through Shazam itself. Opening the link starts in Safari — tap Listen again."));
  dShz.appendChild(shzBody);

  const dTok = el("details", "ss-det"); dTok.append(el("summary", null, "Mic recognition token (AudD)"));
  const tokBody = el("div", "ss-body");
  tokBody.innerHTML = "<p>Lighto can name a song by itself via the <b>AudD</b> recognition API. Paste your own API token — it stays on this device (localStorage) and is only sent to api.audd.io. AudD: 300 free requests on signup, then from $5/mo for 1,000.</p>";
  const tokIn = el("input", "ss-search"); tokIn.type = "password"; tokIn.placeholder = "AudD api_token"; tokIn.autocomplete = "off"; tokIn.setAttribute("aria-label", "AudD token");
  const tokRow = el("div", "ss-urlrow"); const tokSave = el("button", "ss-mini", "Save"); tokSave.type = "button"; const tokClear = el("button", "ss-mini", "Clear"); tokClear.type = "button";
  const tokState = el("div", "ss-fine", ""); tokRow.append(tokSave, tokClear);
  tokBody.append(tokIn, tokRow, tokState); dTok.appendChild(tokBody);

  sheet.append(head, nowEl, listenBtn, msg, search, list, saveBtn, dShz, dTok); display.appendChild(sheet);

  let sheetOpen = false;
  function setSheet(open) {
    sheetOpen = !!open; sheet.hidden = !sheetOpen;
    if (idBtn) { idBtn.classList.toggle("open", sheetOpen); idBtn.setAttribute("aria-expanded", String(sheetOpen)); }
    if (sheetOpen) { renderList(); tokState.textContent = getToken() ? "Token saved on this device ✓" : "No token saved — mic ID is off."; }
  }
  function say(t) { msg.textContent = t || ""; }

  // ---------- applying ----------
  let current = null; // { title, artist, preset|null, generic|null }
  const modeName = (id) => (C.modes.find((m) => m.id === id) || { name: id }).name;
  function applyLook(p) {
    C.setMode(p.mode);
    if (p.mode === "pulsar" && p.sub) C.setPulsarSub(p.sub);
    if (p.theme) C.applyTheme(p.theme);
    if (p.sens) C.setSens(p.sens);
    if (p.scale) C.setScale(p.scale);
    C.setBpmHint(p.bpm || 0);
  }
  function genericFor() {
    const bpm = C.detectedBpm(), e = C.energy();
    const g = bpm ? GENERIC.find((x) => bpm <= x.max) : { name: "Light Trails default", mode: "lighttrails", theme: "afterglow" };
    return Object.assign({}, g, { bpm: bpm || 0, sens: e > 0 && e < 0.12 ? 3.4 : e > 0.35 ? 2.2 : 2.6, scale: 1.3 });
  }
  function selectSong(title, artist, preset, source) {
    let p = preset || matchPreset(title, artist), generic = null, how;
    if (p) { applyLook(p); how = modeName(p.mode) + (p.sub ? " · " + p.sub : "") + (p.bpm ? " · ~" + p.bpm + " BPM" : ""); }
    else { generic = genericFor(); applyLook(generic); how = "No preset yet → " + generic.name + " (" + modeName(generic.mode) + (generic.bpm ? ", " + Math.round(generic.bpm) + " BPM" : "") + ")"; }
    current = { title, artist, preset: p, generic };
    nowEl.textContent = "♪ " + title + (artist ? " — " + artist : "");
    showToast(title + (artist ? " — " + artist : ""), how + (source ? " · " + source : ""));
    try { C.setStatus("♪ " + title, "live"); } catch (_) {}
    renderList();
    return p;
  }

  function renderList() {
    const q = search.value;
    const parsed = parseFreeText(q);
    const qt = toks(parsed ? parsed.title + " " + parsed.artist : q);
    list.textContent = "";
    const items = allPresets().filter((p) => !qt.length || qt.every((t) => hay(p).includes(t)));
    items.forEach((p) => {
      const b = el("button", "ss-item"); b.type = "button";
      if (current && current.preset === p) b.classList.add("on");
      b.append(el("b", null, p.title), el("span", null, " — " + p.artist), el("i", null, modeName(p.mode) + (p.user ? " · saved" : "")));
      b.addEventListener("click", () => { selectSong(p.title, p.artist, p, "picker"); say(p.note || ""); });
      list.appendChild(b);
    });
    if (q.trim() && !items.length) {
      const b = el("button", "ss-item"); b.type = "button";
      const t = parsed || { title: q.trim(), artist: "" };
      b.append(el("b", null, "Use “" + t.title + (t.artist ? " — " + t.artist : "") + "”"), el("i", null, "no preset · generic look by BPM"));
      b.addEventListener("click", () => { selectSong(t.title, t.artist, null, "typed"); });
      list.appendChild(b);
    }
  }
  search.addEventListener("input", () => {
    const parsed = parseFreeText(search.value);
    if (parsed && /discover\s/i.test(search.value)) { const p = matchPreset(parsed.title, parsed.artist); selectSong(parsed.title, parsed.artist, p, "Shazam share"); say(p ? "Matched a preset." : "No preset for that one yet — generic look applied. Use ★ to save one."); }
    renderList();
  });

  saveBtn.addEventListener("click", () => {
    const t = current ? { title: current.title, artist: current.artist } : (parseFreeText(search.value) || { title: search.value.trim(), artist: "" });
    if (!t.title) { say("Pick or type a song first."); return; }
    const u = loadUser().filter((p) => !(norm(p.title) === norm(t.title) && norm(p.artist) === norm(t.artist)));
    const entry = { title: t.title, artist: t.artist, bpm: C.detectedBpm() ? Math.round(C.detectedBpm()) : (current && current.preset && current.preset.bpm) || 0, mode: C.currentMode(), theme: C.getTheme(), sens: Math.round(C.getSens() * 100) / 100, scale: Math.round(C.getScale() * 100) / 100, note: "Your saved look" };
    if (entry.mode === "pulsar") entry.sub = C.getPulsarSub();
    u.push(entry); saveUser(u); say("Saved: " + modeName(entry.mode) + " look for “" + t.title + "”."); renderList();
  });

  // ---------- recognition (AudD, only if a token is saved) ----------
  let busy = false;
  function pickMime() {
    if (typeof MediaRecorder === "undefined") return null;
    for (const m of ["audio/mp4", "audio/webm;codecs=opus", "audio/webm", "audio/ogg"]) { try { if (MediaRecorder.isTypeSupported(m)) return m; } catch (_) {} }
    return "";
  }
  async function listenAndId() {
    if (busy) return;
    const token = getToken();
    if (!token) {
      say("No recognizer token set, so I can’t listen-and-name on my own. Use the Shazam steps below (works now) or search the list. A token can be added under “Mic recognition token”.");
      dShz.open = true; dTok.open = true; return;
    }
    if (!C.isRunning() || !C.getStream()) { say("Tap “Tap to listen” first so Lighto has the mic, then try again."); return; }
    const mime = pickMime();
    if (mime === null) { say("This browser can’t record from the mic here (no MediaRecorder). Use the Shazam steps or the list."); return; }
    busy = true; listenBtn.disabled = true;
    try {
      const rec = new MediaRecorder(new MediaStream(C.getStream().getAudioTracks()), mime ? { mimeType: mime } : undefined);
      const chunks = []; rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      const done = new Promise((res, rej) => { rec.onstop = res; rec.onerror = (e) => rej(e.error || new Error("record error")); });
      rec.start(500); const t0 = performance.now();
      const tick = setInterval(() => { const s = Math.max(0, Math.ceil((REC_MS - (performance.now() - t0)) / 1000)); listenBtn.textContent = "Listening… " + s + "s"; }, 250);
      await new Promise((r) => setTimeout(r, REC_MS)); clearInterval(tick); rec.stop(); await done;
      const type = rec.mimeType || mime || "audio/mp4";
      const blob = new Blob(chunks, { type });
      listenBtn.textContent = "Identifying…"; say("");
      const fd = new FormData(); fd.append("api_token", token); fd.append("file", blob, "lighto-clip." + (/mp4/.test(type) ? "m4a" : /ogg/.test(type) ? "ogg" : "webm"));
      let data;
      try { const r = await fetch(AUDD_URL, { method: "POST", body: fd }); data = await r.json(); }
      catch (e) { say("Couldn’t reach the recognizer (offline or blocked). Try again, or use Shazam / the list."); return; }
      if (data && data.status === "success" && data.result) {
        const p = selectSong(data.result.title, data.result.artist, null, "AudD");
        say(p ? "Identified and matched a preset." : "Identified — no preset for it yet, generic look applied. ★ saves your own.");
      } else if (data && data.status === "success") {
        say("Heard it but no match. Try again closer to the speaker, or pick from the list.");
      } else {
        const code = data && data.error && data.error.error_code;
        say(code === 900 || code === 901 ? "AudD rejected the token (invalid, out of requests, or trial ended). Check it under “Mic recognition token”." : "Recognizer error" + (code ? " (" + code + ")" : "") + ". Try again later.");
      }
    } catch (e) {
      say("Recording failed: " + (e && e.message ? e.message : "unknown") + ". Use Shazam / the list instead.");
    } finally { busy = false; listenBtn.disabled = false; listenBtn.textContent = "🎙 Listen & ID (8 s)"; }
  }

  // ---------- wiring ----------
  if (idBtn) idBtn.addEventListener("click", (e) => { e.stopPropagation(); setSheet(!sheetOpen); });
  closeBtn.addEventListener("click", (e) => { e.stopPropagation(); setSheet(false); });
  listenBtn.addEventListener("click", (e) => { e.stopPropagation(); listenAndId(); });
  sheet.addEventListener("click", (e) => e.stopPropagation());
  sheet.addEventListener("touchend", (e) => e.stopPropagation(), { passive: true });
  copyUrl.addEventListener("click", () => { const t = shortcutUrl; if (navigator.clipboard) navigator.clipboard.writeText(t).then(() => say("Link copied. Add the encoded Title + Artist after “song=” in your Shortcut."), () => say(t)); else say(t); });
  tokSave.addEventListener("click", () => { const v = tokIn.value.trim(); if (!v) { tokState.textContent = "Paste a token first."; return; } try { localStorage.setItem(TOKEN_KEY, v); } catch (_) {} tokIn.value = ""; tokState.textContent = "Token saved on this device ✓"; });
  tokClear.addEventListener("click", () => { try { localStorage.removeItem(TOKEN_KEY); } catch (_) {} tokIn.value = ""; tokState.textContent = "Token cleared — mic ID is off."; });

  // Shortcut / link handoff: ?song=Title - Artist  (or #song=...)
  (function fromUrl() {
    let q = "";
    try { const u = new URL(location.href); q = u.searchParams.get("song") || new URLSearchParams(location.hash.replace(/^#/, "")).get("song") || ""; } catch (_) {}
    if (!q.trim()) return;
    const t = parseFreeText(q) || { title: q.trim(), artist: "" };
    const p = matchPreset(t.title, t.artist);
    setTimeout(() => { selectSong(t.title, t.artist, p, "Shazam link"); }, 300);
    try { history.replaceState(null, "", location.pathname); } catch (_) {}
  })();

  window.LightoSongs = { presets: PRESETS, select: selectSong, match: matchPreset, parse: parseFreeText, open: () => setSheet(true) };
})();
