// Aarogya Live web client: mic -> server -> Gemini Live (Vertex AI) -> speaker, with captions,
// barge-in, clinic noise injection, per-turn latency, tool-call log, doctor brief and cost meter.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const LANG = { 'hi-IN': 'हिन्दी', 'te-IN': 'తెలుగు', 'kn-IN': 'ಕನ್ನಡ', 'ta-IN': 'தமிழ்', 'en-IN': 'English', 'en-US': 'English', 'mr-IN': 'मराठी', 'bn-IN': 'বাংলা' };

let cfg = { price: {}, usdInr: 85 };
fetch('/api/config').then((r) => r.json()).then((c) => { cfg = c; $('#meta').textContent = `${c.model} · ${c.location} · native audio`; }).catch(() => {});

const S = { ws: null, live: false, micCtx: null, outCtx: null, nextT: 0, sources: [], noiseGain: null, noiseOn: false,
  pendingEnd: null, speaking: false, lastVoice: 0, voiceStart: 0, floor: 0.01, playingUntil: 0,
  lat: [], interrupts: 0, turns: 0, pBubble: null, aBubble: null, usage: null };

function setState(text, cls = '') { const p = $('#state'); p.className = 'pill ' + cls; p.querySelector('span').textContent = text; }

// ---------- audio out (24 kHz PCM from Gemini) ----------
function playChunk(buf) {
  const ctx = S.outCtx; const i16 = new Int16Array(buf); const f = new Float32Array(i16.length);
  for (let i = 0; i < i16.length; i++) f[i] = i16[i] / 32768;
  const ab = ctx.createBuffer(1, f.length, 24000); ab.copyToChannel(f, 0);
  const src = ctx.createBufferSource(); src.buffer = ab; src.connect(S.outAnalyser);
  const startAt = Math.max(ctx.currentTime + 0.02, S.nextT);
  src.start(startAt); S.nextT = startAt + ab.duration; S.sources.push(src);
  src.onended = () => { S.sources = S.sources.filter((x) => x !== src); };
  S.playingUntil = performance.now() + (S.nextT - ctx.currentTime) * 1000;
  if (S.pendingEnd != null) {
    const wall = performance.now() + (startAt - ctx.currentTime) * 1000;
    addLatency(Math.round(wall - S.pendingEnd)); S.pendingEnd = null;
  }
}
function stopPlayback() { S.sources.forEach((s) => { try { s.stop(); } catch {} }); S.sources = []; S.nextT = 0; S.playingUntil = 0; }

// ---------- latency ----------
function addLatency(ms, noise = S.noiseOn) {
  if (ms < 0 || ms > 15000) return;
  S.lat.push({ ms, noise }); S.turns++;
  const v = S.lat.map((x) => x.ms).sort((a, b) => a - b);
  const q = (p) => v[Math.min(v.length - 1, Math.floor(p * v.length))];
  $('#latNow').textContent = ms; $('#latMed').textContent = q(0.5); $('#latP90').textContent = q(0.9); $('#turnCount').textContent = S.turns;
  const max = Math.max(1500, ...v);
  $('#bars').innerHTML = S.lat.slice(-20).map((x) => `<i class="${x.noise ? 'n' : ''}" style="height:${Math.round((x.ms / max) * 100)}%"><span>${x.ms}</span></i>`).join('');
  if (S.replay) return;
  if (S.ws?.readyState === 1) S.ws.send(JSON.stringify({ t: 'lat', ms, noise: S.noiseOn ? Number($('#noiseLvl').value) : 0 }));
  fetch('/api/latency', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ms, noise: S.noiseOn ? Number($('#noiseLvl').value) : 0 }) }).catch(() => {});
}
function onLevel(rms) {
  const now = performance.now();
  const aiTalking = now < S.playingUntil;
  if (!S.speaking) S.floor = S.floor * 0.995 + rms * 0.005;
  const th = Math.max(0.018, S.floor * 3);
  if (rms > th) {
    if (!S.speaking) { S.speaking = true; S.voiceStart = now; }
    S.lastVoice = now; S.pendingEnd = null;
  } else if (S.speaking && now - S.lastVoice > 250) {
    S.speaking = false;
    if (S.lastVoice - S.voiceStart > 300 && !aiTalking) S.pendingEnd = S.lastVoice;
  }
}

// ---------- start / stop ----------
async function start() {
  if (S.live) return;
  setState('Connecting…');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
  S.micCtx = new AudioContext({ sampleRate: 16000 });
  S.outCtx = new AudioContext({ sampleRate: 24000 });
  S.outAnalyser = S.outCtx.createAnalyser(); S.outAnalyser.fftSize = 512; S.outAnalyser.connect(S.outCtx.destination);
  await S.micCtx.audioWorklet.addModule('worklets.js');
  const mic = S.micCtx.createMediaStreamSource(stream);
  const cap = new AudioWorkletNode(S.micCtx, 'capture');
  const lvl = new AudioWorkletNode(S.micCtx, 'level');
  mic.connect(cap); mic.connect(lvl);
  lvl.port.onmessage = (e) => onLevel(e.data);
  // Clinic noise is mixed in AFTER the mic, so Gemini hears it exactly; a quieter copy plays on the speaker for viewers.
  const noise = await fetch('noise.mp3').then((r) => r.arrayBuffer()).then((b) => S.micCtx.decodeAudioData(b));
  const nsrc = S.micCtx.createBufferSource(); nsrc.buffer = noise; nsrc.loop = true;
  S.noiseGain = S.micCtx.createGain(); S.noiseGain.gain.value = 0;
  nsrc.connect(S.noiseGain); S.noiseGain.connect(cap); nsrc.start();
  const out = await fetch('noise.mp3').then((r) => r.arrayBuffer()).then((b) => S.outCtx.decodeAudioData(b));
  const osrc = S.outCtx.createBufferSource(); osrc.buffer = out; osrc.loop = true;
  S.noiseSpk = S.outCtx.createGain(); S.noiseSpk.gain.value = 0; osrc.connect(S.noiseSpk); S.noiseSpk.connect(S.outCtx.destination); osrc.start();
  applyNoise();

  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/live?code=${encodeURIComponent(S.code || '')}&lang=${document.getElementById('langSel')?.value || 'auto'}`); ws.binaryType = 'arraybuffer'; S.ws = ws;
  cap.port.onmessage = (e) => { if (ws.readyState === 1 && S.live) ws.send(e.data); };
  ws.onmessage = (e) => (typeof e.data === 'string' ? onEvent(JSON.parse(e.data)) : playChunk(e.data));
  ws.onclose = () => { if (S.live) setState('Disconnected', 'err'); stopAll(false); };
  S.stream = stream;
  animate();
}
function stopAll(closeWs = true) {
  S.live = false; $('#orb').classList.remove('live'); $('#endBtn').hidden = true;
  if (closeWs) try { S.ws?.close(); } catch {}
  S.stream?.getTracks().forEach((t) => t.stop());
  try { S.micCtx?.close(); S.outCtx?.close(); } catch {}
  if ($('#state').className.indexOf('err') < 0) setState('Ended');
}
function applyNoise() {
  const g = S.noiseOn ? Number($('#noiseLvl').value) : 0;
  if (S.noiseGain) S.noiseGain.gain.value = g;
  if (S.noiseSpk) S.noiseSpk.gain.value = g * 0.6;
  $('#noiseBtn').setAttribute('aria-pressed', String(S.noiseOn));
}

// ---------- server events ----------
function bubble(kind) { const d = document.createElement('div'); d.className = 'b ' + kind; $('#convo').appendChild(d); return d; }
function scroll() { const c = $('#convo'); c.scrollTop = c.scrollHeight; }
function onEvent(m) {
  switch (m.t) {
    case 'ready':
      S.live = true; setState('Listening', 'live'); $('#orb').classList.add('live'); $('#endBtn').hidden = false;
      $('#hero').classList.add('small');
      $('#meta').textContent = `${m.model} · ${m.location} · native audio · session ready in ${m.setupMs} ms`;
      break;
    case 'in':
      if (!S.pBubble) { S.pBubble = bubble('p'); S.aBubble = null; }
      S.pBubble.textContent += m.text; scroll(); break;
    case 'out':
      if (!S.aBubble) { S.aBubble = bubble('a'); S.pBubble = null; }
      S.aBubble.textContent += m.text; scroll(); break;
    case 'interrupted':
      stopPlayback(); S.interrupts++; $('#intCount').textContent = S.interrupts;
      if (S.aBubble) S.aBubble.classList.add('cut'); S.aBubble = null; break;
    case 'turn_complete': S.aBubble = null; break;
    case 'tool': onTool(m); break;
    case 'usage': onUsage(m.usage); break;
    case 'scribe': onScribe(m); break;
    case 'error': setState('Error: ' + m.message.slice(0, 60), 'err'); break;
    case 'closed': setState('Session closed', 'err'); break;
  }
}
function onTool(m) {
  const log = $('#log'); log.querySelector('.empty')?.remove();
  const red = m.name === 'raise_emergency';
  const ev = document.createElement('div'); ev.className = 'ev' + (red ? ' red' : '');
  ev.innerHTML = `<b>${esc(m.name)}</b> <span class="sm">${new Date().toLocaleTimeString()} · ${m.ms} ms</span><pre>${esc(JSON.stringify(m.args))}\n→ ${esc(JSON.stringify(m.result))}</pre>`;
  log.prepend(ev);
  if (m.name === 'book_visit' && m.result.token) {
    const r = m.result, b = $('#booked'); b.hidden = false;
    b.innerHTML = `<span class="sm">Your token</span><div class="tok">${esc(r.token)}</div><b>${esc(r.doctor)} · ${esc(r.department)}</b><span>${esc(r.time)} · ${m.args.mode === 'video' ? 'Video call' : esc(r.where)}</span><span class="sm">${esc(r.people_ahead)} people ahead</span>`;
    $('#docTok').textContent = `${r.token} · ${r.time}`;
    $('#brief').className = 'brief'; $('#brief').innerHTML = `<b>${esc(m.args.complaint_en)}</b> · ${esc(r.department)} · ${m.args.mode === 'video' ? 'video' : 'in person'}<ul>${(m.args.key_facts_en || []).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>${m.args.patient_quote ? `<div class="q">“${esc(m.args.patient_quote)}”</div>` : ''}`;
  }
  if (red) { $('#emerg').hidden = false; $('#emergWhy').textContent = m.args.reported_en || ''; }
}
function onScribe(m) {
  for (const f of m.added || []) addChip(f.text_patient || f.text_en);
  if (m.name && !S.nameShown) { addChip(m.name, true); S.nameShown = m.name; }
  if (m.phone) addChip(m.phone.replace(/(\d{5})(\d{5})/, '$1 $2'), true);
  if (m.language) { const l = $('#lang'); l.hidden = false; l.textContent = LANG[m.language] || m.language; }
  if (m.usage) onUsage(m.usage, true);
  if (!(m.added || []).length && !m.phone) return;
  const log = $('#log'); log.querySelector('.empty')?.remove();
  const ev = document.createElement('div'); ev.className = 'ev';
  ev.innerHTML = `<b>scribe → update_record</b> <span class="sm">${esc(m.model)} · ${m.ms} ms · background</span><pre>${esc((m.added || []).map((f) => `${f.kind}: ${f.text_en}`).join('\n'))}${m.phone ? '\nphone ✓' : ''}</pre>`;
  log.prepend(ev);
}
function addChip(t, key = false) { const c = document.createElement('span'); c.className = 'chip' + (key ? ' k' : ''); c.textContent = t; $('#chips').appendChild(c); }
// Live sends usage per turn; each turn re-counts the conversation so far, so the session total is the sum.
const U = { aIn: 0, tIn: 0, aOut: 0, tOut: 0, think: 0, sIn: 0, sOut: 0, turns: 0 };
function onUsage(u, scribeUsage = false) {
  const det = (arr) => Object.fromEntries((arr || []).map((d) => [d.modality, d.tokenCount || 0]));
  if (scribeUsage) { U.sIn += u.promptTokenCount || 0; U.sOut += (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0); }
  else {
    const pin = det(u.promptTokensDetails), pout = det(u.candidatesTokensDetails || u.responseTokensDetails);
    U.aIn += pin.AUDIO || 0; U.tIn += pin.TEXT || 0; U.aOut += pout.AUDIO || 0; U.tOut += pout.TEXT || 0; U.think += u.thoughtsTokenCount || 0; U.turns++;
  }
  const p = cfg.price || {};
  const liveUsd = (U.aIn * p.audioIn + U.tIn * p.textIn + U.aOut * p.audioOut + (U.tOut + U.think) * p.textOut) / 1e6;
  const scribeUsd = (U.sIn * p.textIn + U.sOut * p.textOut) / 1e6;
  const usd = liveUsd + scribeUsd, inr = usd * cfg.usdInr;
  $('#cost').innerHTML = `<div><span class="sm">Audio in / out</span><b>${U.aIn} / ${U.aOut}</b></div><div><span class="sm">Text in / out</span><b>${U.tIn} / ${U.tOut + U.think}</b></div><div><span class="sm">Scribe in / out</span><b>${U.sIn} / ${U.sOut}</b></div><div><span class="sm">Cost so far</span><b>₹${inr.toFixed(2)}</b><span class="sm">$${usd.toFixed(4)}</span></div>`;
  window.__usage = { ...U, usd, inr };
}

// ---------- orb animation from output level ----------
function animate() {
  const a = S.outAnalyser; if (!a) return; const d = new Uint8Array(a.fftSize);
  const tick = () => { if (!S.outCtx || S.outCtx.state === 'closed') return; a.getByteTimeDomainData(d); let s = 0; for (const x of d) s += (x - 128) ** 2; $('#orb span').style.setProperty('--lv', Math.min(1, Math.sqrt(s / d.length) / 30)); requestAnimationFrame(tick); };
  tick();
}

// ---------- replay of a recorded real session (no API calls) ----------
async function replay() {
  if (S.live || S.replay) return;
  S.replay = true; setState('Loading recording…', 'rp');
  const rec = await fetch('replay.json').then((r) => r.json());
  S.outCtx = new AudioContext({ sampleRate: 24000 });
  S.outAnalyser = S.outCtx.createAnalyser(); S.outAnalyser.fftSize = 512; S.outAnalyser.connect(S.outCtx.destination);
  const micGain = S.outCtx.createGain(); micGain.gain.value = 0.9; micGain.connect(S.outCtx.destination);
  let micT = 0; animate();
  const b64 = (x) => { const s = atob(x); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u.buffer; };
  const playMic = (buf) => {
    const i16 = new Int16Array(buf); const ab = S.outCtx.createBuffer(1, i16.length, 16000); const ch = ab.getChannelData(0);
    for (let i = 0; i < i16.length; i++) ch[i] = i16[i] / 32768;
    const src = S.outCtx.createBufferSource(); src.buffer = ab; src.connect(micGain);
    const at = Math.max(S.outCtx.currentTime + 0.05, micT); src.start(at); micT = at + ab.duration;
  };
  const t0 = performance.now();
  for (const [t, k, v] of rec.items) {
    const w = t - (performance.now() - t0); if (w > 4) await new Promise((r) => setTimeout(r, w));
    if (!S.replay) return;
    if (k === 'm') playMic(b64(v));
    else if (k === 'o') playChunk(b64(v));
    else if (k === 'e') {
      if (v.t === 'lat') addLatency(v.ms, !!v.noise);
      else if (v.t === 'ready') { onEvent(v); setState('Replay of a real session', 'rp'); $('#meta').textContent = `${v.model} · ${v.location} · recorded live session, replayed (no API calls)`; }
      else if (v.t !== 'closed' && v.t !== 'error') onEvent(v);
    }
  }
  setState('Replay finished', 'rp'); S.replay = false; $('#orb').classList.remove('live');
}
$('#orb').onclick = () => start().catch((e) => setState('Mic error: ' + e.message, 'err'));
$('#endBtn').onclick = () => { if (S.replay) { S.replay = false; try { S.outCtx.close(); } catch {} setState('Ended'); $('#endBtn').hidden = true; } else stopAll(); };
$('#noiseBtn').onclick = () => { S.noiseOn = !S.noiseOn; applyNoise(); };
$('#noiseLvl').onchange = applyNoise;
