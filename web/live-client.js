// Live voice client used by the app's Talk screen: mic -> server -> Gemini Live -> speaker.
// Emits events through the callback: ready, in, out, interrupted, turn_complete, tool, scribe,
// latency, status, error, closed. finish() stops the mic but lets Aarogya's last words play out.
(function () {
  const L = { ws: null, micCtx: null, outCtx: null, stream: null, sources: [], nextT: 0, playingUntil: 0,
    speaking: false, lastVoice: 0, voiceStart: 0, floor: 0.01, pendingEnd: null, noiseGain: null, noiseSpk: null, noiseOn: false, cb: () => {}, active: false };

  function playChunk(buf) {
    const ctx = L.outCtx; if (!ctx || ctx.state === 'closed') return;
    const i16 = new Int16Array(buf); const ab = ctx.createBuffer(1, i16.length, 24000); const ch = ab.getChannelData(0);
    for (let i = 0; i < i16.length; i++) ch[i] = i16[i] / 32768;
    const src = ctx.createBufferSource(); src.buffer = ab; src.connect(L.analyser);
    const at = Math.max(ctx.currentTime + 0.02, L.nextT); src.start(at); L.nextT = at + ab.duration; L.sources.push(src);
    src.onended = () => { L.sources = L.sources.filter((x) => x !== src); };
    L.playingUntil = performance.now() + (L.nextT - ctx.currentTime) * 1000;
    if (L.pendingEnd != null) { const ms = Math.round(performance.now() + (at - ctx.currentTime) * 1000 - L.pendingEnd); L.pendingEnd = null; if (ms > 0 && ms < 15000) { L.cb('latency', { ms, noise: L.noiseOn }); if (L.ws?.readyState === 1) L.ws.send(JSON.stringify({ t: 'lat', ms, noise: L.noiseOn ? 1 : 0 })); } }
  }
  function stopPlayback() { L.sources.forEach((s) => { try { s.stop(); } catch {} }); L.sources = []; L.nextT = 0; L.playingUntil = 0; }
  function onLevel(rms) {
    const now = performance.now(); const aiTalking = now < L.playingUntil;
    if (!L.speaking) L.floor = L.floor * 0.995 + rms * 0.005;
    if (rms > Math.max(0.018, L.floor * 3)) { if (!L.speaking) { L.speaking = true; L.voiceStart = now; } L.lastVoice = now; L.pendingEnd = null; }
    else if (L.speaking && now - L.lastVoice > 250) { L.speaking = false; if (L.lastVoice - L.voiceStart > 300 && !aiTalking) L.pendingEnd = L.lastVoice; }
  }
  async function start({ code = '', onEvent, noiseLevel = 0.18, mode = '', lang = '', profile = null, linked = false } = {}) {
    stop(); L.cb = onEvent || (() => {}); L.active = true; L.noiseLevel = noiseLevel;
    L.cb('status', 'connecting');
    L.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    L.micCtx = new AudioContext({ sampleRate: 16000 }); L.outCtx = new AudioContext({ sampleRate: 24000 });
    L.analyser = L.outCtx.createAnalyser(); L.analyser.fftSize = 512; L.analyser.connect(L.outCtx.destination);
    await L.micCtx.audioWorklet.addModule('worklets.js');
    const mic = L.micCtx.createMediaStreamSource(L.stream);
    const cap = new AudioWorkletNode(L.micCtx, 'capture'); const lvl = new AudioWorkletNode(L.micCtx, 'level');
    mic.connect(cap); mic.connect(lvl); lvl.port.onmessage = (e) => onLevel(e.data);
    try {
      const nb = await fetch('noise.mp3').then((r) => r.arrayBuffer());
      const n1 = await L.micCtx.decodeAudioData(nb.slice(0)); const s1 = L.micCtx.createBufferSource(); s1.buffer = n1; s1.loop = true;
      L.noiseGain = L.micCtx.createGain(); L.noiseGain.gain.value = 0; s1.connect(L.noiseGain); L.noiseGain.connect(cap); s1.start();
      const n2 = await L.outCtx.decodeAudioData(nb.slice(0)); const s2 = L.outCtx.createBufferSource(); s2.buffer = n2; s2.loop = true;
      L.noiseSpk = L.outCtx.createGain(); L.noiseSpk.gain.value = 0; s2.connect(L.noiseSpk); L.noiseSpk.connect(L.outCtx.destination); s2.start();
      setNoise(L.noiseOn);
    } catch {}
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/live?code=${encodeURIComponent(code)}&mode=${mode}&lang=${lang}&p=${encodeURIComponent(JSON.stringify(profile || null))}&linked=${linked ? 1 : 0}`); ws.binaryType = 'arraybuffer'; L.ws = ws;
    cap.port.onmessage = (e) => { if (ws.readyState === 1 && L.live) ws.send(e.data); };
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string') return playChunk(e.data);
      const m = JSON.parse(e.data);
      if (m.t === 'ready') L.live = true;
      if (m.t === 'interrupted') stopPlayback();
      L.cb(m.t, m);
    };
    ws.onclose = () => { L.live = false; if (L.active) L.cb('closed', {}); };
  }
  function setNoise(on) { L.noiseOn = !!on; const g = on ? L.noiseLevel : 0; if (L.noiseGain) L.noiseGain.gain.value = g; if (L.noiseSpk) L.noiseSpk.gain.value = g * 0.6; }
  function finish() { // stop listening now; close once Aarogya's last words have played
    L.live = false; L.active = false; L.stream?.getTracks().forEach((t) => t.stop());
    const wait = Math.max(0, L.playingUntil - performance.now()) + 300;
    setTimeout(() => { try { L.ws?.close(); } catch {} try { L.micCtx?.close(); L.outCtx?.close(); } catch {} }, wait);
  }
  function stop() {
    L.live = false; L.active = false; stopPlayback();
    try { L.ws?.close(); } catch {} L.stream?.getTracks().forEach((t) => t.stop());
    try { L.micCtx?.close(); } catch {} try { L.outCtx?.close(); } catch {}
    L.ws = null; L.stream = null; L.micCtx = null; L.outCtx = null;
  }
  function level() { if (!L.analyser || !L.outCtx || L.outCtx.state === 'closed') return 0; const d = new Uint8Array(L.analyser.fftSize); L.analyser.getByteTimeDomainData(d); let s = 0; for (const x of d) s += (x - 128) ** 2; return Math.min(1, Math.sqrt(s / d.length) / 30); }
  const setLevel = (v) => { L.noiseLevel = v; setNoise(L.noiseOn); };
  window.AarogyaLive = { start, stop, finish, setNoise, setLevel, level, isSpeaking: () => performance.now() < L.playingUntil, get noiseOn() { return L.noiseOn; } };
})();
