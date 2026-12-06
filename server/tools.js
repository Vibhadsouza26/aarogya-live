// Function declarations the Live model can call, and the mock clinic backend that runs them.
// The backend is in memory: patients, doctors, slots, a token counter, a doctor queue and alerts.
import { DEPARTMENT_NAMES } from './departments.js';

export const toolDeclarations = [
  {
    name: 'lookup_patient',
    description: 'Look up earlier visits for a mobile number, once the patient has given it.',
    behavior: 'BLOCKING',
    parameters: { type: 'OBJECT', properties: { phone: { type: 'STRING' } }, required: ['phone'] },
  },
  {
    name: 'search_hospitals',
    description: 'Find the doctors of one specialty: at the linked hospital if the patient is linked, otherwise at hospitals nearby, best-rated first, with whether Aarogya can book instantly or must phone them. Use after the read-back is confirmed and you have told them which specialist to see.',
    behavior: 'BLOCKING',
    parameters: { type: 'OBJECT', properties: { department: { type: 'STRING', enum: DEPARTMENT_NAMES } }, required: ['department'] },
  },
  {
    name: 'book_visit',
    description: 'After the patient confirms the read-back: route to a department, book the next slot with its doctor, create the doctor brief and issue a token.',
    behavior: 'BLOCKING',
    parameters: {
      type: 'OBJECT',
      properties: {
        department: { type: 'STRING', enum: DEPARTMENT_NAMES },
        complaint_en: { type: 'STRING', description: 'Main complaint in a few English words.' },
        key_facts_en: { type: 'ARRAY', items: { type: 'STRING' }, description: 'The facts that matter most to the doctor, short English phrases.' },
        patient_quote: { type: 'STRING', description: "The patient's own words describing their main problem (from early in the conversation, not booking talk), short, in their language." },
        mode: { type: 'STRING', enum: ['in_person', 'video'] },
        hospital: { type: 'STRING', description: 'The hospital the patient agreed to, exactly as search_hospitals named it. Leave out when linked.' },
      },
      required: ['department', 'complaint_en', 'key_facts_en', 'mode'],
    },
  },
  {
    name: 'raise_emergency',
    description: 'Red-flag symptoms: alert the doctor on duty and show the 108 emergency screen. Call it the moment an emergency is described.',
    behavior: 'BLOCKING',
    parameters: { type: 'OBJECT', properties: { reported_en: { type: 'STRING', description: 'What the patient reported, in English, no guesses at the cause.' } }, required: ['reported_en'] },
  },
];

export const onboardingTools = [{
  name: 'save_profile',
  description: "Save the new user's profile once you have their name, age, sex and whether the app is for family too.",
  behavior: 'BLOCKING',
  parameters: { type: 'OBJECT', properties: {
    name: { type: 'STRING', description: 'Name as they said it, in the script of the language being spoken.' },
    name_latin: { type: 'STRING', description: 'The same name in English letters.' },
    age: { type: 'STRING' },
    sex: { type: 'STRING', enum: ['male', 'female', 'other', 'unsaid'] },
    for_family: { type: 'BOOLEAN' },
    language: { type: 'STRING', description: 'BCP-47 code of the language they spoke.' },
  }, required: ['name', 'age', 'sex', 'for_family'] },
}];

// ---- mock clinic backend ----
// Hospitals near the demo patient (Madhapur, Hyderabad). Sanjeevani is the hospital on Aarogya with the doctor app.
export const HOSPITALS = [
  { name: 'Sanjeevani Hospital', area: 'Madhapur', km: 1.2, rating: 4.7, on_aarogya: true, departments: 'all' },
  { name: 'Lotus Care Clinic', area: 'Kondapur', km: 2.0, rating: 4.6, on_aarogya: false, departments: ['General Medicine', 'Dermatology', 'ENT', 'Paediatrics'] },
  { name: 'Nirmala Hospital', area: 'Gachibowli', km: 3.1, rating: 4.4, on_aarogya: false, departments: 'all' },
];
export const hospitalByName = (n) => HOSPITALS.find((h) => n && h.name.toLowerCase() === String(n).toLowerCase().trim()) || HOSPITALS.find((h) => n && String(n).toLowerCase().includes(h.name.split(' ')[0].toLowerCase()));
function pickHospital(linked, dept, wanted) {
  if (linked) return { h: HOSPITALS[0], why: 'the hospital you are linked to' };
  const w = hospitalByName(wanted); if (w) return { h: w, why: 'the hospital you chose' };
  const has = (h) => h.departments === 'all' || h.departments.includes(dept);
  const h = [...HOSPITALS].sort((a, b) => b.rating - a.rating).find(has) || HOSPITALS[0];
  return { h, why: `the best-rated hospital near you with ${dept} available today (${h.km} km, rated ${h.rating})` };
}
const SPECIALIST = { 'General Medicine': 'general physician', Gastroenterology: 'stomach specialist', Dermatology: 'skin specialist', Gynaecology: "women's health specialist", Orthopaedics: 'bone and joint specialist', Cardiology: 'heart specialist', ENT: 'ear, nose and throat specialist', Paediatrics: "children's doctor", Psychiatry: 'mental health specialist', Neurology: 'nerve and brain specialist', Pulmonology: 'lung specialist' };
const DOCTORS = {
  'General Medicine': { name: 'Dr. Anitha Reddy', room: 'Room 204, 2nd floor', prefix: 'GM' },
  Gastroenterology: { name: 'Dr. Farhan Ali', room: 'Room 112, 1st floor', prefix: 'GE' },
  Dermatology: { name: 'Dr. Meena Iyer', room: 'Room 118, 1st floor', prefix: 'DE' },
  Gynaecology: { name: 'Dr. Kavitha Rao', room: 'Room 301, 3rd floor', prefix: 'GY' },
  Orthopaedics: { name: 'Dr. Suresh Babu', room: 'Room 110, 1st floor', prefix: 'OR' },
  Cardiology: { name: 'Dr. Ramesh Gupta', room: 'Room 210, 2nd floor', prefix: 'CA' },
  ENT: { name: 'Dr. Priya Nair', room: 'Room 120, 1st floor', prefix: 'EN' },
  Paediatrics: { name: 'Dr. Lakshmi Prasad', room: 'Room 105, ground floor', prefix: 'PE' },
  Psychiatry: { name: 'Dr. Arjun Mehta', room: 'Room 305, 3rd floor', prefix: 'PS' },
  Neurology: { name: 'Dr. Sana Khan', room: 'Room 215, 2nd floor', prefix: 'NE' },
  Pulmonology: { name: 'Dr. Vikram Shetty', room: 'Room 220, 2nd floor', prefix: 'PU' },
};
const PAST = {
  '9876543210': { name: 'Ravi Kumar', visits: [{ date: '2026-03-14', where: 'City Clinic', note: 'viral fever, recovered' }], conditions: ['no diabetes', 'no BP'], allergies: ['none known'] },
  '9000000102': { name: 'Sunita Verma', visits: [{ date: '2026-10-02', where: 'This hospital', note: 'type 2 diabetes review' }], conditions: ['type 2 diabetes on metformin'], allergies: ['penicillin'] },
};
export const clinic = { tokens: {}, queue: [], alerts: [], intakes: {} };

function nextSlot(mode) {
  const d = new Date(Date.now() + (mode === 'video' ? 25 : 40) * 60000);
  const m = Math.ceil(d.getMinutes() / 10) * 10; d.setMinutes(m, 0, 0);
  return d.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' });
}

export const intakeOf = (sid) => (clinic.intakes[sid] ||= { facts: [], patient: {}, language: null });

// Merge the scribe's update into the record. Phone numbers are checked in code, not by the model.
export function applyScribe(sid, u) {
  const intake = intakeOf(sid);
  const have = new Set(intake.facts.map((f) => f.text_en.toLowerCase()));
  const added = (u.new_facts || []).filter((f) => f.text_en && !have.has(f.text_en.toLowerCase()));
  intake.facts.push(...added);
  if (u.patient_name) intake.patient.name = u.patient_name;
  if (u.patient_name_latin) intake.patient.name_latin = u.patient_name_latin;
  if (u.age) intake.patient.age = u.age;
  if (u.language) intake.language = u.language;
  let phone = null;
  if (u.phone) {
    const d = String(u.phone).replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '');
    if (/^[6-9]\d{9}$/.test(d) && d !== intake.patient.phone) { intake.patient.phone = d; phone = d; }
  }
  return { added, phone, record: intake };
}

export function runTool(sessionId, name, args = {}) {
  const intake = intakeOf(sessionId);
  switch (name) {
    case 'lookup_patient': {
      const digits = String(args.phone || '').replace(/\D/g, '').slice(-10);
      const rec = PAST[digits];
      intake.history = rec || null;
      return rec ? { status: 'ok', retryable: false, message: 'found earlier visits', ...rec } : { status: 'ok', retryable: false, message: 'no earlier visits on record' };
    }
    case 'book_visit': {
      const dept = DOCTORS[args.department] ? args.department : 'General Medicine';
      const doc = DOCTORS[dept];
      const { h: hosp, why } = pickHospital(!!intake.linked, dept, args.hospital);
      const OTHER = { 'Lotus Care Clinic': 'Dr. R. Menon', 'Nirmala Hospital': 'Dr. S. Kulkarni' };
      const docName = hosp.on_aarogya ? doc.name : (OTHER[hosp.name] || 'the duty doctor');
      if (!hosp.on_aarogya) args.mode = 'in_person';
      clinic.tokens[doc.prefix] = (clinic.tokens[doc.prefix] || 13) + 1;
      const token = `${doc.prefix}-${String(clinic.tokens[doc.prefix]).padStart(3, '0')}`;
      const time = nextSlot(args.mode);
      const ahead = clinic.queue.filter((q) => q.department === dept).length + 2;
      const brief = { id: `${sessionId}-${token}`, token, department: dept, doctor: docName, mode: args.mode, time, complaint: args.complaint_en, facts: args.key_facts_en || [], record: intake.facts.map((f) => ({ kind: f.kind, en: f.text_en, own: f.text_patient })), quote: args.patient_quote || '', patient: { ...intake.patient }, language: intake.language, history: intake.history || null, hospital: hosp.name, linked: !!intake.linked, at: new Date().toISOString(), source: 'aarogya' };
      clinic.queue.push(brief);
      return { status: 'ok', retryable: false, message: hosp.on_aarogya ? 'booked' : 'booked by phoning the hospital reception', booked_by: hosp.on_aarogya ? 'aarogya' : 'phone call', hospital: hosp.name, hospital_area: hosp.area, hospital_km: hosp.km, hospital_rating: hosp.rating, why_this_hospital: why, doctor: docName, department: dept, time, token, where: args.mode === 'video' ? 'a video call link is sent to their phone' : `${hosp.name}, ${doc.room}`, people_ahead: ahead };
    }
    case 'search_hospitals': {
      const dept = DOCTORS[args.department] ? args.department : 'General Medicine';
      const pool = intake.linked ? [HOSPITALS[0]] : HOSPITALS;
      const OTHER = { 'Lotus Care Clinic': 'Dr. R. Menon', 'Nirmala Hospital': 'Dr. S. Kulkarni' };
      const list = pool.filter((h) => h.departments === 'all' || h.departments.includes(dept)).sort((a, b) => b.rating - a.rating)
        .map((h) => ({ name: h.name, area: h.area, km: h.km, rating: h.rating, doctor: h.on_aarogya ? DOCTORS[dept].name : `${OTHER[h.name] || 'Duty doctor'} (${dept})`, booking: h.on_aarogya ? 'books instantly on Aarogya' : 'not on Aarogya: Aarogya phones the reception to book', next_slot: nextSlot('in_person'), video: !!h.on_aarogya }));
      return { status: 'ok', retryable: false, message: `${list.length} found`, department: dept, specialist: SPECIALIST[dept] || dept, linked_only: !!intake.linked, hospitals: list };
    }
    case 'save_profile': {
      intake.patient = { ...intake.patient, name: args.name, name_latin: args.name_latin, age: args.age, sex: args.sex, for_family: args.for_family };
      return { status: 'ok', retryable: false, message: 'Profile saved. Next the user picks a voice.' };
    }
    case 'raise_emergency': {
      const a = { id: `${sessionId}-em-${clinic.alerts.length}`, reported: args.reported_en, at: new Date().toISOString(), patient: { ...intake.patient }, language: intake.language };
      clinic.alerts.push(a);
      return { status: 'ok', retryable: false, message: 'Doctor on duty alerted. Emergency screen with 108 shown to the patient.' };
    }
    default:
      return { status: 'error', retryable: false, message: `unknown tool ${name}` };
  }
}
