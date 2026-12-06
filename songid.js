/* Lighto v30 — Song ID + per-song presets. v30: Lighto Listen (own offline fingerprint matcher, lighto-listen.js)
 * runs first; AudD is only a fallback when the user saved a token. */
/* (v29 notes) Song ID + per-song presets.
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
  const LISTEN_LABEL = "🎧 Lighto Listen";
  const listenBtn = el("button", "ss-listen", LISTEN_LABEL); listenBtn.type = "button";
  const autoBtn = el("button", "ss-auto", "Auto-ID: off"); autoBtn.type = "button"; autoBtn.setAttribute("aria-pressed", "false");
  autoBtn.title = "Re-listen when the music changes and switch the look";
  const listenRow = el("div", "ss-row"); listenRow.append(listenBtn, autoBtn);
  const appleA = el("a", "ss-apple", "♫ Open in Apple Music (add to a playlist)"); appleA.target = "_blank"; appleA.rel = "noopener"; appleA.hidden = true;
  appleA.title = "Opens the song in Apple Music, where you can add it to a playlist";
  const msg = el("div", "ss-msg", "");
  const search = el("input", "ss-search"); search.type = "search"; search.placeholder = "Search songs, or paste a song share…"; search.setAttribute("aria-label", "Search songs"); search.autocomplete = "off"; search.autocapitalize = "off";
  const list = el("div", "ss-list");
  const saveBtn = el("button", "ss-save", "★ Save current look for this song"); saveBtn.type = "button";

  const dShz = el("details", "ss-det"); dShz.append(el("summary", null, "Use iPhone Recognize Music / Shazam app"));
  const shzBody = el("div", "ss-body");
  shzBody.innerHTML = "<p><b>Quick:</b> swipe into Control Center → <b>Recognize Music</b> (or open Shazam), then tap the result → Share → copy. Paste it in the search box above — Lighto reads “discover <i>Title</i> by <i>Artist</i>” and applies that song’s look.</p>" +
    "<p><b>One tap with a Shortcut:</b> make a Shortcut: <i>Recognize Music</i> → <i>URL Encode</i> (Title + Artist) → <i>Open URLs</i> with the link below. Lighto opens already styled for the song.</p>";
  const shortcutUrl = location.origin + location.pathname + "?song=";
  const urlRow = el("div", "ss-urlrow"); const urlTxt = el("code", null, shortcutUrl + "‹Title Artist›");
  const copyUrl = el("button", "ss-mini", "Copy"); copyUrl.type = "button"; urlRow.append(urlTxt, copyUrl); shzBody.appendChild(urlRow);
  shzBody.appendChild(el("p", "ss-fine", "For songs outside Lighto’s own library. Opening the link starts in Safari — tap to listen again."));
  dShz.appendChild(shzBody);

  const dTok = el("details", "ss-det"); dTok.append(el("summary", null, "Mic recognition token (AudD)"));
  const tokBody = el("div", "ss-body");
  tokBody.innerHTML = "<p>Lighto Listen knows the songs in its own library offline. For anything else it can ask the <b>AudD</b> recognition API. Paste your own API token — it stays on this device (localStorage) and is only sent to api.audd.io. AudD: 300 free requests on signup, then from $5/mo for 1,000.</p>";
  const tokIn = el("input", "ss-search"); tokIn.type = "password"; tokIn.placeholder = "AudD api_token"; tokIn.autocomplete = "off"; tokIn.setAttribute("aria-label", "AudD token");
  const tokRow = el("div", "ss-urlrow"); const tokSave = el("button", "ss-mini", "Save"); tokSave.type = "button"; const tokClear = el("button", "ss-mini", "Clear"); tokClear.type = "button";
  const tokState = el("div", "ss-fine", ""); tokRow.append(tokSave, tokClear);
  tokBody.append(tokIn, tokRow, tokState); dTok.appendChild(tokBody);

  const dHist = el("details", "ss-det"); dHist.append(el("summary", null, "Recent songs"));
  const histList = el("div", "ss-list ss-hist"); dHist.appendChild(histList);
  sheet.append(head, nowEl, appleA, listenRow, msg, search, list, saveBtn, dHist, dShz, dTok); display.appendChild(sheet);

  let sheetOpen = false;
  function setSheet(open) {
    sheetOpen = !!open; sheet.hidden = !sheetOpen;
    if (idBtn) { idBtn.classList.toggle("open", sheetOpen); idBtn.setAttribute("aria-expanded", String(sheetOpen)); }
    if (sheetOpen) { renderList(); renderHist(); tokState.textContent = getToken() ? "Token saved on this device ✓" : "No token saved — only Lighto’s own library is used."; }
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
  // ---------- history ----------
  const HIST_KEY = "lighto-song-history";
  function loadHist() { try { const a = JSON.parse(localStorage.getItem(HIST_KEY) || "[]"); return Array.isArray(a) ? a : []; } catch (_) { return []; } }
  function pushHist(e) {
    const h = loadHist().filter((x) => !(norm(x.title) === norm(e.title) && norm(x.artist) === norm(e.artist)));
    h.unshift(e); try { localStorage.setItem(HIST_KEY, JSON.stringify(h.slice(0, 25))); } catch (_) {}
    renderHist();
  }
  function renderHist() {
    histList.textContent = ""; const h = loadHist();
    if (!h.length) { histList.appendChild(el("div", "ss-fine", "Nothing yet — identified or picked songs show up here.")); return; }
    h.forEach((e) => {
      const b = el("button", "ss-item"); b.type = "button";
      const when = new Date(e.at); const ts = when.toLocaleDateString([], { month: "short", day: "numeric" }) + " " + when.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
      b.append(el("b", null, e.title), el("span", null, e.artist ? " — " + e.artist : ""), el("i", null, e.source + " · " + ts));
      b.addEventListener("click", () => selectSong(e.title, e.artist, null, "history", { appleMusicUrl: e.apple, noHist: true }));
      histList.appendChild(b);
    });
  }
  function selectSong(title, artist, preset, source, extra) {
    extra = extra || {};
    let p = preset || matchPreset(title, artist), generic = null, how;
    if (p) { applyLook(p); how = modeName(p.mode) + (p.sub ? " · " + p.sub : "") + (p.bpm ? " · ~" + p.bpm + " BPM" : ""); }
    else { generic = genericFor(); applyLook(generic); how = "No preset yet → " + generic.name + " (" + modeName(generic.mode) + (generic.bpm ? ", " + Math.round(generic.bpm) + " BPM" : "") + ")"; }
    current = { title, artist, preset: p, generic };
    nowEl.textContent = "♪ " + title + (artist ? " — " + artist : "");
    const L = window.LightoListen;
    appleA.href = extra.appleMusicUrl || (L ? L.appleMusicUrl(title, artist) : "https://music.apple.com/us/search?term=" + encodeURIComponent(title + " " + (artist || "")));
    appleA.hidden = false;
    if (!extra.grid) { C.setBeatGrid(null); lock.song = null; }
    if (!extra.noHist) pushHist({ title, artist: artist || "", source: source || "", at: Date.now(), apple: extra.appleMusicUrl || "" });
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
    if (parsed && /discover\s/i.test(search.value)) { const p = matchPreset(parsed.title, parsed.artist); selectSong(parsed.title, parsed.artist, p, "pasted"); say(p ? "Matched a preset." : "No preset for that one yet — generic look applied. Use ★ to save one."); }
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

  // ---------- recognition: Lighto Listen (own library, offline) -> AudD fallback (only with a token) ----------
  let busy = false;
  const lock = { song: null, at: 0, bpm: 0, until: 0 };
  let lastAudd = 0;
  function applyGrid(res) {
    if (!(res.bpm > 0) || res.beat0 == null) return null;
    const until = res.endedAt + Math.max(5, res.dur - res.positionS) * 1000 + 1500;
    const g = { bpm: res.bpm, downAt: res.endedAt - (res.positionS - res.beat0) * 1000, until };
    return g;
  }
  async function listenAndId(auto) {
    if (busy) return;
    const L = window.LightoListen, A = C.getAudio();
    if (!C.isRunning() || !A.context || !A.source) { if (!auto) say("Tap “Tap to listen” first so Lighto has the mic, then try again."); return; }
    if (!L) { say("Lighto Listen didn’t load. Reload the page."); return; }
    busy = true; listenBtn.disabled = true; listenBtn.textContent = "Loading library…";
    try {
      let res;
      try { res = await L.listen({ context: A.context, source: A.source, seconds: 12, minSeconds: 5, stepSeconds: 2.5,
        onProgress: (sec, tot) => { listenBtn.textContent = (auto ? "Auto · " : "") + "Listening… " + Math.max(0, Math.ceil(tot - sec)) + "s"; } }); }
      catch (e) { say("Couldn’t load Lighto’s song library (" + (e && e.message ? e.message : "error") + ")."); return; }
      if (res.match) {
        if (auto && lock.song === res.id) { lock.at = performance.now(); return; } // same song still playing
        const g = applyGrid(res);
        selectSong(res.title, res.artist, null, "Lighto Listen", { grid: !!g });
        if (g) { C.setBeatGrid(g); C.setBpmHint(res.bpm); }
        Object.assign(lock, { song: res.id, at: performance.now(), bpm: C.detectedBpm() || res.bpm, until: g ? g.until : 0 });
        say("Lighto Listen: matched at " + fmtT(res.positionS) + " (score " + res.score + ")" + (g ? " · beat counter locked to the song’s bar grid" : ""));
        return;
      }
      const token = getToken();
      const tooSoon = auto && performance.now() - lastAudd < 300000;
      if (token && res.samples && res.samples.length && !tooSoon) {
        listenBtn.textContent = "Asking AudD…"; lastAudd = performance.now();
        const r = await L.audd(res.samples, res.sampleRate, token);
        if (r.match) { selectSong(r.title, r.artist, null, "AudD", { appleMusicUrl: r.appleMusicUrl }); lock.song = "audd:" + norm(r.title); lock.at = performance.now(); say("Not in Lighto’s library — AudD named it."); return; }
        if (!auto) say(r.error === "network" ? "Not in Lighto’s library, and AudD couldn’t be reached." : /audd-90[01]/.test(r.error || "") ? "Not in Lighto’s library, and AudD rejected the token (invalid, used up, or trial ended)." : "Not in Lighto’s library, and AudD didn’t recognize it either. Try closer to the speaker.");
        return;
      }
      if (!auto) say("Not in Lighto’s library (" + L.songs().length + " songs)." + (token ? "" : " Add an AudD token below for any other song, or use Recognize Music + paste."));
    } finally { busy = false; listenBtn.disabled = false; listenBtn.textContent = LISTEN_LABEL; }
  }
  const fmtT = (s) => Math.floor(s / 60) + ":" + String(Math.floor(s % 60)).padStart(2, "0");

  // ---------- Auto-ID: re-listen when the music changes ----------
  const AUTO_KEY = "lighto-auto-id";
  let autoOn = false, autoTimer = 0;
  const mon = { quietMs: 0, musicMs: 0, changeAt: 0, lastTry: 0, bpmOffMs: 0 };
  function setAuto(on) {
    autoOn = !!on; autoBtn.textContent = "Auto-ID: " + (autoOn ? "on" : "off"); autoBtn.classList.toggle("on", autoOn); autoBtn.setAttribute("aria-pressed", String(autoOn));
    try { localStorage.setItem(AUTO_KEY, autoOn ? "1" : "0"); } catch (_) {}
    clearInterval(autoTimer); autoTimer = 0;
    if (autoOn) { mon.changeAt = performance.now(); autoTimer = setInterval(autoTick, 500); }
  }
  function autoTick() {
    if (!C.isRunning() || busy) return;
    const now = performance.now(), e = C.energy();
    if (e < 0.02) { mon.quietMs += 500; mon.musicMs = 0; }
    else { if (mon.quietMs >= 1500) mon.changeAt = now; mon.quietMs = 0; mon.musicMs += 500; }      // gap then music = new track
    const b = C.detectedBpm();
    if (lock.song && lock.bpm && b) { const r = b / lock.bpm, off = Math.min(Math.abs(r - 1), Math.abs(r * 2 - 1), Math.abs(r / 2 - 1)); mon.bpmOffMs = off > 0.06 ? mon.bpmOffMs + 500 : 0; if (mon.bpmOffMs >= 5000) { mon.changeAt = now; mon.bpmOffMs = 0; lock.bpm = b; } }
    if (lock.until && now > lock.until) { mon.changeAt = now; lock.until = 0; }                     // known song should have ended
    if (mon.musicMs < 2000) return;
    const sinceTry = now - mon.lastTry;
    const due = (mon.changeAt > mon.lastTry && sinceTry > 4000) || (!lock.song && sinceTry > 25000) || (lock.song && sinceTry > 120000);
    if (due) { mon.lastTry = now; listenAndId(true); }
  }

  // ---------- wiring ----------
  if (idBtn) idBtn.addEventListener("click", (e) => { e.stopPropagation(); setSheet(!sheetOpen); });
  closeBtn.addEventListener("click", (e) => { e.stopPropagation(); setSheet(false); });
  listenBtn.addEventListener("click", (e) => { e.stopPropagation(); mon.lastTry = performance.now(); listenAndId(false); });
  autoBtn.addEventListener("click", (e) => { e.stopPropagation(); setAuto(!autoOn); });
  try { if (localStorage.getItem(AUTO_KEY) === "1") setAuto(true); } catch (_) {}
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
    setTimeout(() => { selectSong(t.title, t.artist, p, "Shortcut link"); }, 300);
    try { history.replaceState(null, "", location.pathname); } catch (_) {}
  })();

  window.LightoSongs = { presets: PRESETS, select: selectSong, match: matchPreset, parse: parseFreeText, open: () => setSheet(true), listen: listenAndId, auto: setAuto };
})();
