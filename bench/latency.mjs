// Latency under clinic noise, measured against Gemini Live on Vertex AI.
// For each clip and noise level: open a fresh Live session, stream the patient's words in real time
// (40 ms chunks) with clinic noise mixed in at the given signal-to-noise ratio, keep streaming the
// noise afterwards (the clinic doesn't go quiet), and time from the end of the words to the first
// audio byte of Aarogya's reply. Also records what Gemini heard (input transcription).
// Usage: GCP_PROJECT=... node bench/latency.mjs [runsPerCell=3]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openLive, pick } from '../server/live.js';
import { systemInstruction } from '../server/prompt.js';
import { toolDeclarations } from '../server/tools.js';
import { config } from '../server/config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const RUNS = Number(process.argv[2] || 3);
const SNRS = (process.env.SNRS||'null,20,10,5').split(',').map(x=>x==='null'?null:Number(x)); // null = no noise; dB of speech over noise
const readWav = (f) => { const b = fs.readFileSync(f); let o = 12; while (b.toString('ascii', o, o + 4) !== 'data') o += 8 + b.readUInt32LE(o + 4); const n = b.readUInt32LE(o + 4); return new Int16Array(b.buffer.slice(b.byteOffset + o + 8, b.byteOffset + o + 8 + n)); };
const rms = (a) => { let s = 0; for (const x of a) s += x * x; return Math.sqrt(s / a.length) || 1; };
const noise = readWav(path.join(here, '..', 'assets', 'clinic_noise.wav'));
const ONLY = process.env.CLIPS ? process.env.CLIPS.split(',') : null;
const clips0 = fs.readdirSync(path.join(here, 'clips')).filter((f) => f.endsWith('.wav')).map((f) => ({ name: f.replace('.wav', ''), pcm: readWav(path.join(here, 'clips', f)) }));
const clips = ONLY ? clips0.filter((c) => ONLY.includes(c.name)) : clips0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function trial(clip, snr) {
  const speechRms = rms(clip.pcm), noiseRms = rms(noise);
  const gain = snr == null ? 0 : speechRms / noiseRms / Math.pow(10, snr / 20);
  let off = Math.floor(Math.random() * (noise.length - 16000 * 12));
  const lead = 8000, tail = 16000 * 6; // 0.5 s noise before speech, up to 6 s after
  const total = lead + clip.pcm.length + tail;
  let firstAudio = null, heard = '', said = '', endAt = null, tools = [];
  const t0 = Date.now();
  const live = await openLive({ systemInstruction: systemInstruction(), tools: toolDeclarations, handlers: { onMessage: (m) => {
    const sc = pick(m, 'serverContent', 'server_content');
    if (sc) {
      for (const p of pick(sc, 'modelTurn', 'model_turn')?.parts || []) if (pick(p, 'inlineData', 'inline_data')?.data && firstAudio == null && endAt) firstAudio = Date.now();
      const it = pick(sc, 'inputTranscription', 'input_transcription'); if (it?.text) heard += it.text;
      const ot = pick(sc, 'outputTranscription', 'output_transcription'); if (ot?.text) said += ot.text;
    }
    const tc = pick(m, 'toolCall', 'tool_call');
    if (tc) { const calls = pick(tc, 'functionCalls', 'function_calls') || []; tools.push(...calls.map((c) => c.name)); live.sendToolResponse(calls.map((c) => ({ id: c.id, name: c.name, response: { status: 'ok', retryable: false, message: 'saved' } }))); }
  } } });
  const setupMs = Date.now() - t0;
  const CH = 640; const start = Date.now();
  for (let i = 0; i < total; i += CH) {
    const chunk = new Int16Array(CH);
    for (let j = 0; j < CH; j++) {
      const k = i + j; const sp = k >= lead && k < lead + clip.pcm.length ? clip.pcm[k - lead] : 0;
      const nz = gain ? noise[(off + k) % noise.length] * gain : 0;
      chunk[j] = Math.max(-32768, Math.min(32767, sp + nz));
    }
    if (i + CH >= lead + clip.pcm.length && endAt == null) endAt = start + ((lead + clip.pcm.length) / 16000) * 1000;
    live.sendAudio(new Uint8Array(chunk.buffer));
    const due = start + ((i + CH) / 16000) * 1000; const w = due - Date.now(); if (w > 0) await sleep(w);
    if (firstAudio) break;
  }
  await sleep(1500);
  live.close();
  return { clip: clip.name, snr, setupMs, latencyMs: firstAudio ? Math.round(firstAudio - endAt) : null, heard: heard.trim(), said: said.trim().slice(0, 160), tools };
}

const results = [];
console.log(`model ${config.model} @ ${config.location}; ${clips.length} clips x ${SNRS.length} noise levels x ${RUNS} runs`);
for (const snr of SNRS) for (const clip of clips) for (let r = 0; r < RUNS; r++) {
  try { const x = await trial(clip, snr); results.push(x); console.log(`${snr == null ? 'clean' : snr + ' dB'}\t${clip.name}\t${x.latencyMs ?? 'no reply'} ms\theard: ${x.heard.slice(0, 70)}`); }
  catch (e) { console.log(`${snr}\t${clip.name}\tERROR ${e.message}`); results.push({ clip: clip.name, snr, error: e.message }); }
}
fs.mkdirSync(path.join(here, 'out'), { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
fs.writeFileSync(path.join(here, 'out', `latency-${stamp}.json`), JSON.stringify({ model: config.model, location: config.location, results }, null, 2));
const q = (v, p) => v[Math.min(v.length - 1, Math.floor(p * v.length))];
console.log('\nnoise\tn\tp50 ms\tp90 ms\tno reply');
for (const snr of SNRS) {
  const cell = results.filter((x) => x.snr === snr); const v = cell.map((x) => x.latencyMs).filter((x) => x != null).sort((a, b) => a - b);
  console.log(`${snr == null ? 'clean' : snr + ' dB SNR'}\t${cell.length}\t${v.length ? q(v, 0.5) : '-'}\t${v.length ? q(v, 0.9) : '-'}\t${cell.length - v.length}`);
}
