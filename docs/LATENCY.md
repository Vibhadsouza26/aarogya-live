# Latency under clinic noise

**What is measured:** time from the end of the patient's words to the first audio byte of Aarogya's spoken reply, at the server, with Gemini Live native audio (`gemini-3.8-live`, Vertex AI `asia-south1`, Mumbai). The test client ran in Bengaluru. The browser adds playback buffering on top (about 20 to 60 ms); the live demo shows that full figure on screen for every turn.

**How:** `bench/latency.mjs`. For each clip and noise level, a fresh Live session; the patient's words are streamed in real time (40 ms chunks, 16 kHz PCM) with clinic noise mixed in at a fixed signal-to-noise ratio, and **the noise keeps playing after the patient stops**, as in a real waiting room. So Gemini has to decide the turn is over while the room is still loud.

**Clips** (macOS voices): Hindi, Hinglish (Hindi-English code-switched), Telugu, Kannada, Indian English. **Noise** (`assets/clinic_noise.wav`, generated, licence-free): seven overlapping voices in Hindi, Telugu, Kannada, Tamil and English, a token announcement with a chime, room hum.

## Results (6 Dec 2026, 60 trials, 3 per clip per level)

| Clinic noise | Trials | p50 | p90 | No reply |
|---|---|---|---|---|
| None | 15 | 1,103 ms | 1,218 ms | 0 |
| 20 dB SNR | 15 | 1,288 ms | 1,439 ms | 0 |
| 10 dB SNR | 15 | 1,189 ms | 1,440 ms | 0 |
| 5 dB SNR (very loud) | 15 | 1,250 ms | 1,531 ms | 0 |

- Every trial got a reply. At 5 dB the patient's words were transcribed correctly in 14 of 15 trials (one Hinglish clip lost its first word).
- Raw per-trial data: `docs/latency-results.json`.

## Full conversation under noise
`bench/conversation.mjs` plays a whole spoken Hindi intake (each answer after Aarogya finishes speaking) with clinic noise running throughout. At 10 dB SNR: 6 turns, p50 1,341 ms, p90 2,098 ms per turn.

**Limitation found:** at 10 dB, a bystander's sentence inside the noise ("दवाई की पर्ची कहाँ मिलेगी?") was once taken as the patient's words. Aarogya answered politely and returned to the question, but in a real clinic a close-talking mic, or a short "is this the patient speaking?" check, would be needed. Next step: test with recorded real OPD audio.
