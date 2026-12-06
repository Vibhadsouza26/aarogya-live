// A full spoken intake, start to booking, against Gemini Live on Vertex AI: plays recorded patient
// answers one at a time (each after Aarogya finishes speaking), with optional clinic noise running
// the whole time. Reports per-turn latency, tools fired, conversation length, and cost from Gemini's
// own token counts (voice agent + scribe). Usage: node bench/conversation.mjs [snrDb|clean]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openLive, pick } from '../server/live.js';
import { systemInstruction } from '../server/prompt.js';
import { toolDeclarations, runTool, applyScribe, intakeOf } from '../server/tools.js';
import { scribe } from '../server/scribe.js';
import { config } from '../server/config.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = process.argv[2] || 'clean'; const SNR = arg === 'clean' ? null : Number(arg);
const readWav = (f) => { const b = fs.readFileSync(f); let o = 12; while (b.toString('ascii', o, o + 4) !== 'data') o += 8 + b.readUInt32LE(o + 4); const n = b.readUInt32LE(o + 4); return new Int16Array(b.buffer.slice(b.byteOffset + o + 8, b.byteOffset + o + 8 + n)); };
const rms = (a) => { let s = 0; for (const x of a) s += x * x; return Math.sqrt(s / a.length) || 1; };
const noise = readWav(path.join(here, '..', 'assets', 'clinic_noise.wav'));
const dir = path.join(here, 'convo');
const answers = fs.readdirSync(dir).filter((f) => f.endsWith('.wav')).sort((a, b) => parseInt(a.slice(1)) - parseInt(b.slice(1))).map((f) => readWav(path.join(dir, f)));
const speechRms = rms(answers[0]); const gain = SNR == null ? 0 : speechRms / rms(noise) / Math.pow(10, SNR / 20);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sid = 'bench-' + Date.now();
const U = { aIn: 0, tIn: 0, aOut: 0, tOut: 0, think: 0, sIn: 0, sOut: 0, turns: 0 };
const det = (arr) => Object.fromEntries((arr || []).map((d) => [d.modality, d.tokenCount || 0]));
const log = []; const lat = []; const tools = [];
let said = '', heard = '', turnDone = false, endAt = null, gotAudio = false, booked = false, lines = [];

const live = await openLive({ systemInstruction: systemInstruction(), tools: toolDeclarations, handlers: { onMessage: (m) => {
  const sc = pick(m, 'serverContent');
  if (sc) {
    for (const p of sc.modelTurn?.parts || []) if (p.inlineData?.data && !gotAudio) { gotAudio = true; if (endAt) lat.push(Date.now() - endAt); }
    if (sc.inputTranscription?.text) heard += sc.inputTranscription.text;
    if (sc.outputTranscription?.text) said += sc.outputTranscription.text;
    if (sc.turnComplete && said) { turnDone = true; }
  }
  const u = pick(m, 'usageMetadata');
  if (u) { const pin = det(u.promptTokensDetails), pout = det(u.candidatesTokensDetails); U.aIn += pin.AUDIO || 0; U.tIn += pin.TEXT || 0; U.aOut += pout.AUDIO || 0; U.tOut += pout.TEXT || 0; U.think += u.thoughtsTokenCount || 0; U.turns++; }
  const tc = pick(m, 'toolCall');
  if (tc) { live.sendToolResponse(tc.functionCalls.map((c) => { const r = runTool(sid, c.name, c.args); tools.push(c.name); if (c.name === 'book_visit') booked = r; log.push(`  [tool] ${c.name} ${JSON.stringify(c.args)}`); return { id: c.id, name: c.name, response: r }; })); }
} } });

let off = 0; const CH = 640; let clock = Date.now(), sent = 0;
async function stream(pcm) { // real-time: speech (or silence) plus noise
  const len = pcm ? pcm.length : CH;
  for (let i = 0; i < len; i += CH) {
    const c = new Int16Array(CH);
    for (let j = 0; j < CH; j++) { const sp = pcm && i + j < pcm.length ? pcm[i + j] : 0; c[j] = Math.max(-32768, Math.min(32767, sp + (gain ? noise[(off++) % noise.length] * gain : 0))); }
    live.sendAudio(new Uint8Array(c.buffer)); sent += CH;
    const w = clock + (sent / 16000) * 1000 - Date.now(); if (w > 0) await sleep(w);
  }
}
const t0 = Date.now();
for (let k = 0; k < answers.length && !(booked && k > 0 && log.at(-1)?.startsWith('A:')); k++) {
  await stream(new Int16Array(4800)); // 0.3 s pause before speaking
  heard = ''; await stream(answers[k]); endAt = Date.now(); gotAudio = false; turnDone = false;
  const lim = Date.now() + 15000; while (!turnDone && Date.now() < lim) await stream(null);
  log.push(`P: ${heard.trim()}`, `A: ${said.trim()}`);
  lines.push(`Patient: ${heard.trim()}`, `Aarogya: ${said.trim()}`); said = '';
  try { const s = await scribe({ transcript: lines.join('\n'), record: { facts: intakeOf(sid).facts.map((f) => f.text_en), patient: intakeOf(sid).patient } }); applyScribe(sid, s.out); U.sIn += s.usage.promptTokenCount || 0; U.sOut += (s.usage.candidatesTokenCount || 0) + (s.usage.thoughtsTokenCount || 0); } catch (e) { log.push('  [scribe error] ' + e.message); }
  if (booked && k >= 6) break;
}
const secs = Math.round((Date.now() - t0) / 1000);
live.close();
const p = config.price;
const liveUsd = (U.aIn * p.audioIn + U.tIn * p.textIn + U.aOut * p.audioOut + (U.tOut + U.think) * p.textOut) / 1e6;
const scribeUsd = (U.sIn * p.textIn + U.sOut * p.textOut) / 1e6;
const v = [...lat].sort((a, b) => a - b); const q = (x) => v[Math.min(v.length - 1, Math.floor(x * v.length))];
console.log(log.join('\n'));
const res = { model: config.model, location: config.location, noise: SNR == null ? 'clean' : `${SNR} dB SNR`, seconds: secs, turns: lat.length, latency_ms: { p50: q(0.5), p90: q(0.9), all: lat }, tools, booked: !!booked, tokens: U, usd: { live: +liveUsd.toFixed(5), scribe: +scribeUsd.toFixed(5), total: +(liveUsd + scribeUsd).toFixed(5) }, inr_total: +((liveUsd + scribeUsd) * config.usdInr).toFixed(2), prices_per_m: p, record: intakeOf(sid) };
console.log(JSON.stringify({ ...res, record: undefined }, null, 1));
fs.mkdirSync(path.join(here, 'out'), { recursive: true });
fs.writeFileSync(path.join(here, 'out', `conversation-${arg}-${Date.now()}.json`), JSON.stringify({ ...res, transcript: log }, null, 2));
process.exit(0);
