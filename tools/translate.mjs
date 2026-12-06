// Translate the app's patient-facing strings into Indian languages with Gemini (Vertex AI).
// One-off build step; output: web/i18n.js. Fixed instructions first (identical for every call,
// so they can be cached), the strings to translate last. Usage: node tools/translate.mjs [codes...]
import fs from 'node:fs';
import { accessToken, resolveProject } from '../server/live.js';

const LANGS = {
  hi: ['Hindi', 'Devanagari'], ta: ['Tamil', 'Tamil'], kn: ['Kannada', 'Kannada'], mr: ['Marathi', 'Devanagari'],
  bn: ['Bengali', 'Bengali'], ml: ['Malayalam', 'Malayalam'], gu: ['Gujarati', 'Gujarati'], pa: ['Punjabi', 'Gurmukhi'],
  or: ['Odia', 'Odia'], ur: ['Urdu', 'Urdu (Nastaliq/Arabic)'],
};
// Strings that name the patient's language: each language gets its own version.
const LANG_NAMED = ['Aarogya always speaks Telugu. This only changes how the words look.', "I can hear you clearly. I'll talk to you in Telugu.", 'Listening… Telugu', 'Listen in Telugu', 'Speaks Telugu', 'Tap and tell me in Telugu', 'Hear it in Telugu', 'On call · Telugu', 'Telugu', 'Sent to you in Telugu and English', 'Captions · Dr. Anitha speaks Telugu'];
const base = JSON.parse(fs.readFileSync(process.env.KEYS || 'tools/i18n_keys.json', 'utf8')).filter((k) => !LANG_NAMED.includes(k) && !/translated into Telugu and English only/.test(k));

const SYSTEM = `You translate the on-screen text of Aarogya, a healthcare app for patients in India, many of whom are elderly, anxious, or new to smartphones.
Rules:
- Plain, warm, everyday words a patient would say at home; not formal or bookish. Respectful forms of "you".
- Aarogya (the app's voice, "I") is a woman: in languages with gendered verbs, Aarogya's own first-person verbs and any verb with Aarogya as subject are feminine (Hindi "मैं याद दिलाऊँगी", "Aarogya हमेशा हिंदी बोलती है").
- Never assume the PATIENT's gender: verbs and adjectives about "you" must not change with gender. Prefer forms like requests ("बताइए"), "आपको ... है", or subjunctive/plural-honorific forms that are the same for everyone; avoid "आप जुड़े/जुड़ीं", "आप चाहते/चाहती हैं".
- Keep English words people in India actually use in that language, written in the target script: doctor, video, token, BP, sugar, report, scan, tablet, OK, ID, QR, SMS, PDF.
- Keep numbers, times (6:00 PM), codes (AR 4821 7730, SJ-2048, GM-014), units (101°F, km) and symbols (★ · → ✓ … " ") exactly as they are.
- Person and place names (Ravi Kumar, Dr. Anitha Reddy, Sanjeevani, Madhapur, Hyderabad) are written in the target script, sounding the same. "Dr." becomes the usual word for doctor.
- Keep it as short as the English; these are buttons, labels and short sentences.
- Medicine names (Paracetamol 650 mg, Cetirizine 10 mg) stay in English letters.
For every input item return:
- "native": the translation in the language's own script.
- "latin": the SAME translation written in English letters the way people type it on WhatsApp (e.g. Hindi "Aapko bukhaar kab se hai?"), keeping English words in normal English spelling.`;

const schema = { type: 'OBJECT', properties: { items: { type: 'ARRAY', items: { type: 'OBJECT', properties: { i: { type: 'INTEGER' }, native: { type: 'STRING' }, latin: { type: 'STRING' } }, required: ['i', 'native', 'latin'] } } }, required: ['items'] };
const project = await resolveProject();
let token = await accessToken();
const usage = { calls: 0, prompt: 0, cached: 0, out: 0 };

async function call(lang, list) {
  const [name, script] = LANGS[lang];
  const body = {
    systemInstruction: { parts: [{ text: SYSTEM }] },
    contents: [{ role: 'user', parts: [{ text: `Target language: ${name} (${script} script).\nTranslate each item. Return every index.\n${JSON.stringify(list.map((s, i) => ({ i, en: s })))}` }] }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0.2, thinkingConfig: { thinkingLevel: 'LOW' } },
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch(`https://aiplatform.googleapis.com/v1/projects/${project}/locations/global/publishers/google/models/gemini-3.8-flash:generateContent`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-Goog-User-Project': project, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!r.ok) { console.log(`  ${lang} retry: ${j.error?.message?.slice(0, 100)}`); await new Promise((s) => setTimeout(s, 2000)); continue; }
    const u = j.usageMetadata || {}; usage.calls++; usage.prompt += u.promptTokenCount || 0; usage.cached += u.cachedContentTokenCount || 0; usage.out += (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0);
    const items = JSON.parse(j.candidates[0].content.parts.map((p) => p.text).join('')).items;
    const out = {}; for (const it of items) if (list[it.i] != null) out[list[it.i]] = [it.native, it.latin];
    const missing = list.filter((s) => !out[s]);
    if (missing.length && attempt < 2) { Object.assign(out, await call(lang, missing)); }
    return out;
  }
  return {};
}

const want = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(LANGS);
const result = fs.existsSync('web/i18n.json') ? JSON.parse(fs.readFileSync('web/i18n.json', 'utf8')) : {};
await Promise.all(want.map(async (lang) => {
  const name = LANGS[lang][0];
  const list = process.env.KEYS ? [...base] : [...base, ...LANG_NAMED.map((s) => s.replaceAll('Telugu', name))];
  const chunks = []; for (let i = 0; i < list.length; i += 90) chunks.push(list.slice(i, i + 90));
  const parts = await Promise.all(chunks.map((c) => call(lang, c)));
  result[lang] = Object.assign(result[lang] || {}, ...parts);
  console.log(`${lang} ${name}: ${Object.keys(result[lang]).length}/${list.length} strings`);
}));
fs.writeFileSync('web/i18n.json', JSON.stringify(result));
fs.writeFileSync('web/i18n.js', 'window.I18N=' + JSON.stringify(result) + ';');
const usd = (usage.prompt * 0.75 + usage.out * 4.5) / 1e6;
console.log(`calls ${usage.calls}, prompt tokens ${usage.prompt} (cached ${usage.cached}, hit rate ${(100 * usage.cached / Math.max(1, usage.prompt)).toFixed(1)}%), output ${usage.out}, est. cost $${usd.toFixed(3)} without cache discount`);
