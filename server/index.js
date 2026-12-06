// Aarogya Live server: serves the web app and bridges each browser session to a Gemini Live
// session on Vertex AI. Tool calls from the model run here, against the mock clinic backend.
import express from 'express';
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { openLive, pick } from './live.js';
import { systemInstruction } from './prompt.js';
import { toolDeclarations, runTool, clinic, applyScribe, intakeOf } from './tools.js';
import { scribe } from './scribe.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(express.json());
app.use(express.static(path.join(here, '..', 'web')));
const latencies = [];
app.post('/api/latency', (q, r) => { const x = { ms: Number(q.body?.ms), noise: Number(q.body?.noise || 0), at: Date.now() }; if (x.ms > 0) { latencies.push(x); console.log(`[latency] ${x.ms} ms noise=${x.noise}`); } r.json({ ok: true }); });
app.get('/api/latency', (_q, r) => r.json(latencies));
app.get('/api/health', (_q, r) => r.json({ ok: true, model: config.model, location: config.location }));
app.get('/api/clinic', (_q, r) => r.json({ queue: clinic.queue, alerts: clinic.alerts }));
app.get('/api/config', (_q, r) => r.json({ model: config.model, location: config.location, price: config.price, usdInr: config.usdInr }));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/live' });

wss.on('connection', async (browser, req) => {
  const sid = randomUUID().slice(0, 8);
  const url = new URL(req.url, 'http://x');
  const voice = url.searchParams.get('voice') || config.voice;
  const send = (o) => browser.readyState === 1 && browser.send(JSON.stringify(o));
  let live;
  const t0 = Date.now();
  try {
    live = await openLive({
      systemInstruction: systemInstruction(),
      tools: toolDeclarations,
      voice,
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
  send({ t: 'ready', sid, model: config.model, location: config.location, setupMs: Date.now() - t0 });
  // Cost guard for the public demo: one conversation lasts at most MAX_SESSION_MIN minutes.
  const cap = setTimeout(() => { send({ t: 'error', message: 'Demo session limit reached. Tap to start again.' }); try { browser.close(); } catch {} }, Number(process.env.MAX_SESSION_MIN || 8) * 60000);

  // Transcript for the scribe: patient and Aarogya lines, built from Live's transcriptions.
  const lines = []; let cur = null;
  const addText = (who, text) => { if (!cur || cur.who !== who) { cur = { who, text: '' }; lines.push(cur); } cur.text += text; };
  let scribing = false, again = false;
  async function runScribe() {
    if (scribing) { again = true; return; }
    if (!lines.some((l) => l.who === 'Patient')) return;
    scribing = true;
    try {
      const transcript = lines.map((l) => `${l.who}: ${l.text.trim()}`).join('\n');
      const rec = intakeOf(sid);
      const { out, ms, usage, model } = await scribe({ transcript, record: { facts: rec.facts.map((f) => f.text_en), patient: rec.patient } });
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
        if (inl?.data && browser.readyState === 1) browser.send(Buffer.from(inl.data, 'base64'));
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
      const responses = calls.map((c) => {
        const s = Date.now();
        const result = runTool(sid, c.name, c.args || {});
        send({ t: 'tool', id: c.id, name: c.name, args: c.args || {}, result, ms: Date.now() - s });
        console.log(`[${sid}] tool ${c.name} ${JSON.stringify(c.args || {}).slice(0, 160)}`);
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
    if (isBinary) return live.sendAudio(data);
    try {
      const o = JSON.parse(data.toString());
      if (o.t === 'text') live.sendText(o.text);
      if (o.t === 'audio_end') live.sendAudioEnd();
    } catch {}
  });
  browser.on('close', () => { clearTimeout(cap); live?.close(); console.log(`[${sid}] closed after ${Math.round((Date.now() - t0) / 1000)} s`); });
});

server.listen(config.port, () => console.log(`Aarogya Live on http://localhost:${config.port}  (model ${config.model} @ ${config.location})`));
