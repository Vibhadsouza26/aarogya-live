# Aarogya — voice-first patient intake on Gemini Live

A patient walks into a busy Indian clinic, taps once and **talks in their own language**. Aarogya, a voice agent built on **Gemini Live native audio (audio-to-audio) on Vertex AI**, takes the history like a kind nurse, one question at a time, reads it back, books the right doctor and gives a token. The doctor gets a brief before the patient walks in. It **never diagnoses** and **never suggests medicines**; red-flag symptoms go straight to an emergency screen with 108.

**Live demo:** https://aarogya-live-772065055264.asia-south1.run.app (Chrome, allow the microphone; headphones help barge-in on laptop speakers)
- The full patient and doctor app. Tap **"How are you feeling today?"** (or the mic in the tab bar) to talk to Aarogya live; the booking it makes fills the confirmation screen, and an emergency opens the 108 screen. Other screens are the clickable product design.
- **Under the hood** (`/lab.html`): the same live conversation with per-turn latency, every backend action, the doctor's brief and the running cost.
- Demo limits protect the credits: 8 minutes per conversation, 6 conversations per visitor per day, 40 per day overall.

## What the demo shows
- **Live voice with natural turn-taking and barge-in:** talk over Aarogya and it stops and listens. Interruptions are counted on screen.
- **Many languages, code-switching:** Hindi, Telugu, Kannada, Tamil, English and mixes like Hinglish in one conversation, with no language menu.
- **Realistic clinic noise:** the *Clinic noise* switch mixes a busy-OPD soundtrack (other patients in five languages, a token announcement) into the mic stream, so Gemini hears it.
- **Real backend actions from speech:** Gemini calls `lookup_patient`, `book_visit` (department → doctor, slot, token, doctor brief) and `raise_emergency`. A second Gemini agent, the scribe, writes the intake record in the background.
- **Visible latency:** every turn shows the time from when you stop speaking to Aarogya's first sound.
- **Cost:** a running cost for the conversation from Gemini's own token counts.

## Measured
| | Result | Details |
|---|---|---|
| Response latency, quiet | p50 1.10 s, p90 1.22 s | `docs/LATENCY.md` |
| Response latency, very loud clinic (5 dB SNR) | p50 1.25 s, p90 1.53 s, 15/15 replied | 60 trials, 5 languages |
| Full intake to booked visit | 8 turns, 88 s | `docs/conversation-clean.json` |
| Cost per full intake | ₹5.56 ($0.065) | `docs/ECONOMICS.md` |

## How it works
```
Browser mic (16 kHz PCM) ──WebSocket──▶ Node server (Cloud Run, Mumbai) ──WebSocket──▶ Gemini Live, gemini-3.8-live (Vertex AI asia-south1)
        ▲  24 kHz PCM audio, captions, events          │  tool calls → mock clinic backend (patients, doctors, slots, tokens, alerts)
        └──────────────────────────────────────────────┤  transcript → scribe agent, gemini-3.8-flash → intake record
```
- **Two agents.** The *voice agent* (Gemini Live) only talks and calls blocking tools that need an answer before it can speak: patient lookup, booking, emergency. The *scribe* (Gemini 3.8 Flash, JSON schema output) reads the live transcript after each patient turn and updates the record, so the voice never pauses to take notes.
- **Credentials never reach the browser.** The server opens the Live session with Application Default Credentials (Cloud Run's service account, or `gcloud` locally).
- **Safety in the instructions and the tools:** emergencies are checked every turn; no diagnosis, no medicines; gender-neutral phrasing in gendered languages; read-back before booking; the doctor, time and token are spoken only from the tool result.

| Path | What |
|---|---|
| `server/index.js` | Web server and browser ⇄ Live bridge; runs tool calls and the scribe |
| `server/live.js` | Minimal Vertex AI Live API client (BidiGenerateContent WebSocket) |
| `server/prompt.js` | Voice agent instructions |
| `server/tools.js` | Function declarations and the mock clinic backend |
| `server/scribe.js` | Scribe agent (Gemini 3.8 Flash) |
| `web/index.html` | The full app; its Talk screen runs Gemini Live through `web/live-client.js` |
| `web/lab.html` | Under the hood: live conversation with latency, actions, doctor brief and cost |
| `bench/latency.mjs` | Latency under noise: 5 languages × 4 noise levels |
| `bench/conversation.mjs` | A full spoken intake, start to booking, with cost |
| `assets/clinic_noise.wav` | Generated clinic soundtrack (licence-free) |

## Run it
Needs Node 20+ and a Google Cloud project with the Vertex AI API enabled.
```bash
gcloud auth application-default login
npm install
GCP_PROJECT=your-project-id npm start          # http://localhost:8080
GCP_PROJECT=your-project-id node bench/latency.mjs 3
GCP_PROJECT=your-project-id node bench/conversation.mjs 10
```
Settings (environment): `GCP_PROJECT`, `GCP_LOCATION` (default `asia-south1`), `LIVE_MODEL` (default `gemini-3.8-live`), `LIVE_VOICE` (default `Kore`), `SCRIBE_MODEL` (default `gemini-3.8-flash`), `PRICE_*_PER_M`, `MAX_SESSION_MIN`.

Deploy: `gcloud run deploy aarogya-live --source . --region asia-south1 --allow-unauthenticated --session-affinity --timeout 3600 --set-env-vars GCP_PROJECT=your-project-id`

## Limits, honestly
- The clinic backend is a mock (in memory). Patients, doctors and history are invented.
- No clinician has reviewed the question logic yet.
- At 10 dB SNR a bystander's sentence was once taken as the patient's (see `docs/LATENCY.md`).
- Test voices are synthetic; next is recorded real OPD audio and real patients' voices, with consent.
