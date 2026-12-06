// Aarogya Live server: serves the web app and bridges each browser session to a Gemini Live
// session on Vertex AI. Tool calls from the model run here, against the mock clinic backend.
import express from 'express';
import compression from 'compression';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { openLive, pick } from './live.js';
import { systemInstruction, onboardingInstruction, sessionContext } from './prompt.js';
import { toolDeclarations, onboardingTools, runTool, clinic, applyScribe, intakeOf, hospitalByName } from './tools.js';
import { scribe } from './scribe.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(compression());
app.use(express.json());
app.use(express.static(path.join(here, '..', 'web')));
const latencies = [];
app.post('/api/latency', (q, r) => { const x = { ms: Number(q.body?.ms), noise: Number(q.body?.noise || 0), at: Date.now() }; if (x.ms > 0) { latencies.push(x); console.log(`[latency] ${x.ms} ms noise=${x.noise}`); } r.json({ ok: true }); });
app.get('/api/latency', (_q, r) => r.json(latencies));
app.get('/api/health', (_q, r) => r.json({ ok: true, model: config.model, location: config.location }));
app.get('/api/clinic', (_q, r) => r.json({ queue: [...clinic.queue].reverse(), alerts: [...clinic.alerts].reverse() }));

// The doctor's spoken brief: Gemini Live reads a short English summary aloud (same Kore voice). Cached per booking.
export const BCP = { en: 'en-IN', hi: 'hi-IN', te: 'te-IN', ta: 'ta-IN', kn: 'kn-IN', mr: 'mr-IN', bn: 'bn-IN', ml: 'ml-IN', gu: 'gu-IN', pa: 'pa-IN', or: 'or-IN', ur: 'ur-IN' };
const LANG_EN = { 'hi-IN': 'Hindi', 'te-IN': 'Telugu', 'kn-IN': 'Kannada', 'ta-IN': 'Tamil', 'en-IN': 'English', 'mr-IN': 'Marathi', 'bn-IN': 'Bengali', 'ml-IN': 'Malayalam', 'gu-IN': 'Gujarati', 'pa-IN': 'Punjabi', 'ur-IN': 'Urdu' };
export function briefText(b) {
  const p = b.patient || {}; const who = p.name_latin || (/^[\x00-\x7F]+$/.test(p.name || '') ? p.name : 'The patient');
  const LAB = { problem: 'Complaint', where: 'Where', since: 'Since', severity: 'Severity', worse: 'Worse with', better: 'Better with', other_symptoms: 'Also', tried: 'Tried', history: 'History', allergy: 'Allergy', reports: 'Reports' };
  const g = {}; for (const f of b.record || []) (g[f.kind] ||= []).push(f.en.replace(/^(has|have|having)\s+/i, ''));
  const lines = Object.keys(LAB).filter((k) => g[k]).map((k) => `${LAB[k]}: ${[...new Set(g[k])].join(', ')}.`);
  const hist = b.history?.visits?.length ? ` On record: ${b.history.visits.map((v) => v.note).join('; ')}; ${[...(b.history.conditions || []), ...(b.history.allergies || []).map((a) => 'allergies ' + a)].join(', ')}.` : ' No earlier visits on record.';
  const sex = p.sex === 'male' ? ', male' : p.sex === 'female' ? ', female' : '';
  return `${who}${p.age ? ', ' + p.age : ''}${sex}. Speaks ${LANG_EN[b.language] || 'English'}. ${b.mode === 'video' ? 'Video consult' : 'Clinic visit'} at ${b.time}, token ${b.token}. Main complaint: ${b.complaint}. ${lines.length ? lines.join(' ') : (b.facts || []).join('. ') + '.'} No red flags reported.${hist}`;
}
const audioCache = new Map();
const audioPending = new Map();
async function makeBriefAudio(b) {
  if (audioCache.has(b.id)) return audioCache.get(b.id);
  if (audioPending.has(b.id)) return audioPending.get(b.id);
  const job = (async () => {
    const chunks = []; let done = false;
    const s = await openLive({ systemInstruction: 'You read short clinical briefs aloud to a doctor. Read the text you are given exactly as written, calmly and clearly, at a steady pace, with a natural Indian English accent. Add nothing.', tools: [], languageCode: 'en-IN', handlers: { onMessage: (m) => { const sc = pick(m, 'serverContent'); if (sc) { for (const p of sc.modelTurn?.parts || []) if (p.inlineData?.data) chunks.push(Buffer.from(p.inlineData.data, 'base64')); if (sc.turnComplete && chunks.length) done = true; } } } });
    s.sendText(briefText(b));
    for (let i = 0; i < 150 && !done; i++) await new Promise((res) => setTimeout(res, 200));
    s.close();
    const pcm = Buffer.concat(chunks); if (!pcm.length) throw new Error('no audio');
    const h = Buffer.alloc(44);
    h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(24000, 24); h.writeUInt32LE(48000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
    const wav = Buffer.concat([h, pcm]); audioCache.set(b.id, wav);
    console.log(`[brief] ${b.token} audio ${(pcm.length / 48000).toFixed(1)} s`);
    return wav;
  })().finally(() => audioPending.delete(b.id));
  audioPending.set(b.id, job); return job;
}
export const warmBrief = (b) => makeBriefAudio(b).catch((e) => console.error('[brief] warm failed', e.message));
app.get('/api/brief-audio', async (q, r) => {
  const b = clinic.queue.find((x) => x.id === q.query.id); if (!b) return r.status(404).end();
  try { const wav = await makeBriefAudio(b); r.set('Cache-Control', 'no-store').type('audio/wav').send(wav); }
  catch (e) { console.error('[brief] failed', e.message); r.status(500).end(); }
});
app.get('/api/brief-text', (q, r) => { const b = clinic.queue.find((x) => x.id === q.query.id); r.json({ text: b ? briefText(b) : '' }); });
app.get('/api/config', (_q, r) => r.json({ model: config.model, location: config.location, price: config.price, usdInr: config.usdInr }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/live' });

// Cost guards for the public demo: sessions per day (whole site and per visitor), plus a per-session time cap.
// DEMO_CODE is optional; when set, live sessions need it.
const DEMO_CODE = process.env.DEMO_CODE || '';
const MAX_PER_DAY = Number(process.env.MAX_SESSIONS_PER_DAY || 40);
const MAX_PER_IP = Number(process.env.MAX_SESSIONS_PER_IP || 6);
const day = { date: '', n: 0, ip: new Map() };
const codeOk = (c) => { if (!DEMO_CODE) return true; const a = Buffer.from(String(c || '')), b = Buffer.from(DEMO_CODE); return a.length === b.length && timingSafeEqual(a, b); };
app.get('/api/check', (q, r) => r.json({ ok: codeOk(q.query.code) }));

wss.on('connection', async (browser, req) => {
  const sid = randomUUID().slice(0, 8);
  const url = new URL(req.url, 'http://x');
  const today = new Date().toISOString().slice(0, 10); if (day.date !== today) { day.date = today; day.n = 0; day.ip.clear(); }
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  if (!codeOk(url.searchParams.get('code'))) { browser.send(JSON.stringify({ t: 'error', message: 'Access code needed for live sessions.' })); return browser.close(); }
  if ((day.ip.get(ip) || 0) >= MAX_PER_IP) { browser.send(JSON.stringify({ t: 'error', message: 'You have reached today\'s demo limit. Please try again tomorrow.' })); return browser.close(); }
  if (day.n >= MAX_PER_DAY) { browser.send(JSON.stringify({ t: 'error', message: 'Today\'s demo limit is reached. Please try again tomorrow.' })); return browser.close(); }
  day.n++; day.ip.set(ip, (day.ip.get(ip) || 0) + 1);
  // Optional recording of the session (mic in, audio out, events) for the replay.
  const rec = process.env.RECORD_DIR ? { start: Date.now(), items: [] } : null;
  const R = (k, v) => rec && rec.items.push([Date.now() - rec.start, k, v]);
  const voice = url.searchParams.get('voice') || config.voice;
  const onboard = url.searchParams.get('mode') === 'onboard';
  const rawLang = url.searchParams.get('lang') || 'auto';
  const autoLang = rawLang === 'auto';
  const appLang = autoLang ? 'auto' : rawLang.slice(0, 2);
  let profile = null; try { profile = JSON.parse(url.searchParams.get('p') || 'null'); } catch {}
  const linked = url.searchParams.get('linked') === '1';
  intakeOf(sid).linked = linked;
  // A known patient: seed the record from setup and look up their history before the conversation starts.
  if (!onboard && profile?.phone) {
    const intake = intakeOf(sid);
    intake.patient = { name: profile.name, name_latin: profile.name_latin, age: profile.age, sex: profile.sex, phone: String(profile.phone).replace(/\D/g, '').slice(-10) };
    const h = runTool(sid, 'lookup_patient', { phone: intake.patient.phone });
    if (h.visits) profile.history = h;
  }
  const send = (o) => { R('e', o); return browser.readyState === 1 && browser.send(JSON.stringify(o)); };
  let live;
  const t0 = Date.now();
  try {
    live = await openLive({
      systemInstruction: onboard ? onboardingInstruction(appLang) : systemInstruction() + sessionContext({ lang: autoLang ? '' : appLang, profile, linked }),
      tools: onboard ? onboardingTools : toolDeclarations,
      voice,
      languageCode: autoLang ? null : ({ en: 'en-IN', hi: 'hi-IN', te: 'te-IN', ta: 'ta-IN', mr: 'mr-IN' }[appLang] || null),
      transcriptionLanguages: autoLang ? Object.values(BCP) : [...new Set([BCP[appLang] || 'en-IN', 'en-IN'])],
      extraSetup: { realtimeInputConfig: { automaticActivityDetection: { startOfSpeechSensitivity: 'START_SENSITIVITY_LOW' } } },
      handlers: {
        onMessage: (m) => handle(m),
        onClose: (code, reason) => { send({ t: 'closed', code, reason }); try { browser.close(); } catch {} },
      },
    });
  } catch (e) {
    console.error(`[${sid}] live open failed:`, e.message);
    send({ t: 'error', message: e.message });
    return browser.close();
  }
  console.log(`[${sid}] live session open in ${Date.now() - t0} ms (${config.model} @ ${config.location}, voice ${voice})`);
  send({ t: 'ready', sid, model: config.model, location: config.location, setupMs: Date.now() - t0, mode: onboard ? 'onboard' : 'intake' });
  if (onboard) live.sendText('(The person has just opened setup. Greet them now.)');
  // Cost guard for the public demo: one conversation lasts at most MAX_SESSION_MIN minutes.
  const cap = setTimeout(() => { send({ t: 'error', message: 'Demo session limit reached. Tap to start again.' }); try { browser.close(); } catch {} }, Number(process.env.MAX_SESSION_MIN || 8) * 60000);

  // Transcript for the scribe: patient and Aarogya lines, built from Live's transcriptions.
  const lines = []; let cur = null;
  const addText = (who, text) => { if (!cur || cur.who !== who) { cur = { who, text: '' }; lines.push(cur); } cur.text += text; };
  let scribing = false, again = false;
  async function runScribe() {
    if (scribing) { again = true; return; }
    if (onboard || !lines.some((l) => l.who === 'Patient')) return;
    scribing = true;
    try {
      const transcript = lines.map((l) => `${l.who}: ${l.text.trim()}`).join('\n');
      const rec = intakeOf(sid);
      const { out, ms, usage, model } = await scribe({ transcript, record: { facts: rec.facts.map((f) => f.text_en), patient: rec.patient }, appLanguage: autoLang ? 'the language they speak' : (BCP[appLang] || 'en-IN') });
      const { added, phone, record } = applyScribe(sid, out);
      send({ t: 'scribe', model, ms, added, name: out.patient_name, phone, language: out.language, usage, record });
      console.log(`[${sid}] scribe ${ms} ms +${added.length} facts${phone ? ' phone' : ''}`);
    } catch (e) { console.error(`[${sid}] scribe failed: ${e.message}`); }
    scribing = false;
    if (again) { again = false; runScribe(); }
  }

  function handle(m) {
    const sc = pick(m, 'serverContent', 'server_content');
    if (sc) {
      const turn = pick(sc, 'modelTurn', 'model_turn');
      for (const p of turn?.parts || []) {
        const inl = pick(p, 'inlineData', 'inline_data');
        if (inl?.data) { R('o', inl.data); if (browser.readyState === 1) browser.send(Buffer.from(inl.data, 'base64')); }
      }
      const it = pick(sc, 'inputTranscription', 'input_transcription');
      if (it?.text) { addText('Patient', it.text); send({ t: 'in', text: it.text, finished: !!it.finished }); }
      const ot = pick(sc, 'outputTranscription', 'output_transcription');
      if (ot?.text) { if (cur?.who === 'Patient') runScribe(); addText('Aarogya', ot.text); send({ t: 'out', text: ot.text, finished: !!ot.finished }); }
      if (sc.interrupted) send({ t: 'interrupted' });
      if (pick(sc, 'turnComplete', 'turn_complete')) send({ t: 'turn_complete' });
      if (pick(sc, 'generationComplete', 'generation_complete')) send({ t: 'gen_complete' });
    }
    const tc = pick(m, 'toolCall', 'tool_call');
    if (tc) {
      const calls = pick(tc, 'functionCalls', 'function_calls') || [];
      const phoned = calls.find((c) => c.name === 'book_visit' && !intakeOf(sid).linked && hospitalByName(c.args?.hospital) && !hospitalByName(c.args.hospital).on_aarogya);
      if (phoned) {
        const h = hospitalByName(phoned.args.hospital).name; const p = intakeOf(sid).patient || {};
        const steps = [`Calling ${h}`, 'Talking to reception', `Asked for the earliest slot for ${p.name_latin || p.name || 'the patient'}`, 'Slot confirmed', 'Sent the summary to the hospital'];
        steps.forEach((t, i) => setTimeout(() => send({ t: 'call_step', hospital: h, step: t, i, n: steps.length }), i * 1300));
        setTimeout(() => finishCalls(calls), steps.length * 1300);
      } else finishCalls(calls);
    }
    function finishCalls(calls) {
      const responses = calls.map((c) => {
        const s = Date.now();
        const result = runTool(sid, c.name, c.args || {});
        send({ t: 'tool', id: c.id, name: c.name, args: c.args || {}, result, ms: Date.now() - s });
        console.log(`[${sid}] tool ${c.name} ${JSON.stringify(c.args || {}).slice(0, 160)}`);
        if (c.name === 'book_visit' && result.token) { const bk = clinic.queue[clinic.queue.length - 1]; if (bk && bk.hospital === 'Sanjeevani Hospital') warmBrief(bk); }
        return { id: c.id, name: c.name, response: result };
      });
      live.sendToolResponse(responses);
    }
    const cancel = pick(m, 'toolCallCancellation', 'tool_call_cancellation');
    if (cancel) send({ t: 'tool_cancel', ids: cancel.ids });
    const usage = pick(m, 'usageMetadata', 'usage_metadata');
    if (usage) send({ t: 'usage', usage });
    const goAway = pick(m, 'goAway', 'go_away');
    if (goAway) send({ t: 'go_away', timeLeft: goAway.timeLeft });
    const it2 = pick(m, 'inputTranscription', 'input_transcription');
    if (it2?.text) send({ t: 'in', text: it2.text, finished: !!it2.finished });
    const ot2 = pick(m, 'outputTranscription', 'output_transcription');
    if (ot2?.text) send({ t: 'out', text: ot2.text, finished: !!ot2.finished });
  }

  browser.on('message', (data, isBinary) => {
    if (isBinary) { R('m', Buffer.from(data).toString('base64')); return live.sendAudio(data); }
    try {
      const o = JSON.parse(data.toString());
      if (o.t === 'lat') R('e', { t: 'lat', ms: o.ms, noise: o.noise });
      if (o.t === 'text') live.sendText(o.text);
      if (o.t === 'audio_end') live.sendAudioEnd();
    } catch {}
  });
  browser.on('close', () => { clearTimeout(cap); live?.close();
    if (rec) { fs.mkdirSync(process.env.RECORD_DIR, { recursive: true }); fs.writeFileSync(path.join(process.env.RECORD_DIR, `session-${sid}.json`), JSON.stringify(rec)); } console.log(`[${sid}] closed after ${Math.round((Date.now() - t0) / 1000)} s`); });
});

server.listen(config.port, () => console.log(`Aarogya Live on http://localhost:${config.port}  (model ${config.model} @ ${config.location})`));
