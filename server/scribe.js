// The scribe: a second Gemini agent (text model) that listens to the live transcript and keeps the
// intake record up to date in the background, so the voice agent never pauses to take notes.
// Fixed instructions come first and are identical on every call; the transcript is appended last.
import { accessToken, resolveProject } from './live.js';

const MODEL = process.env.SCRIBE_MODEL || 'gemini-3.8-flash';
const KINDS = ['problem', 'where', 'since', 'severity', 'worse', 'better', 'other_symptoms', 'tried', 'history', 'allergy', 'reports'];
const INSTRUCTIONS = `You are the scribe at a hospital intake desk. You read the live conversation between a patient and the voice assistant, and keep the patient's intake record up to date for the doctor.
Return only facts the PATIENT said that are not already in the current record: symptoms, where, since when, how bad, what makes it worse or better, other symptoms (including ones they say they do NOT have), medicines or remedies tried, past illnesses and habits, allergies, reports. One fact per item, 2 to 5 words each, in English for the doctor (text_en) and in the patient's own language and script (text_patient). Never add a diagnosis or anything the patient did not say.
Also return the patient's name exactly as said (in the patient's script) and the same name in English letters (patient_name_latin), age, the mobile number digits, and the BCP-47 code of the language the patient is speaking (e.g. hi-IN, te-IN, kn-IN, ta-IN, en-IN; use the main language when they mix with English). Use null when not said.`;

const schema = {
  type: 'OBJECT',
  properties: {
    new_facts: { type: 'ARRAY', items: { type: 'OBJECT', properties: { kind: { type: 'STRING', enum: KINDS }, text_en: { type: 'STRING' }, text_patient: { type: 'STRING' } }, required: ['kind', 'text_en', 'text_patient'] } },
    patient_name: { type: 'STRING', nullable: true },
    patient_name_latin: { type: 'STRING', nullable: true },
    age: { type: 'STRING', nullable: true },
    phone: { type: 'STRING', nullable: true },
    language: { type: 'STRING', nullable: true, enum: ['hi-IN', 'te-IN', 'ta-IN', 'kn-IN', 'mr-IN', 'bn-IN', 'ml-IN', 'gu-IN', 'pa-IN', 'or-IN', 'ur-IN', 'en-IN'] },
  },
  required: ['new_facts', 'patient_name', 'patient_name_latin', 'age', 'phone', 'language'],
};

export async function scribe({ transcript, record, appLanguage = 'en-IN' }) {
  const project = await resolveProject();
  const token = await accessToken();
  const t0 = Date.now();
  const body = {
    systemInstruction: { parts: [{ text: INSTRUCTIONS }] },
    contents: [{ role: 'user', parts: [{ text: `The patient chose ${appLanguage} in the app. Speech recognition sometimes mislabels or mistranslates a few words (for example into a foreign language); ignore such fragments and never record a fact you cannot tie to what the patient clearly said.\n\nCurrent record:\n${JSON.stringify(record)}\n\nConversation so far:\n${transcript}` }] }],
    generationConfig: { responseMimeType: 'application/json', responseSchema: schema, temperature: 0, thinkingConfig: { thinkingLevel: 'LOW' } },
  };
  const r = await fetch(`https://aiplatform.googleapis.com/v1/projects/${project}/locations/global/publishers/google/models/${MODEL}:generateContent`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-Goog-User-Project': project, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message || `scribe HTTP ${r.status}`);
  const text = j.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '{}';
  return { out: JSON.parse(text), ms: Date.now() - t0, usage: j.usageMetadata, model: MODEL };
}
