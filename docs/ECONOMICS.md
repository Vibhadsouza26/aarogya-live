# Clinic unit economics

## 1. What one patient intake costs (measured)
Measured with `bench/conversation.mjs`: a full spoken Hindi intake on `gemini-3.8-live` (Vertex AI, Mumbai), ending in a booked visit and doctor brief. Costs come from Gemini's own `usageMetadata` token counts, for the voice agent plus the scribe agent (`gemini-3.8-flash`).

| Run | Turns | Length | Booked | Tokens (audio in / out, text in / out) | Cost |
|---|---|---|---|---|---|
| Quiet room | 8 | 88 s | yes | 8,161 / 1,007 audio · 17,958 / 1,301 text · scribe 5,858 / 1,127 | **$0.065 = ₹5.56** |
| Busy OPD (10 dB SNR) | 6 | 137 s | not finished in script | 4,851 / 939 audio · 12,349 / 981 text · scribe 6,717 / 789 | $0.048 = ₹4.09 |

Prices used (US$ per 1M tokens): audio in 3.00, audio out 12.00, text in 0.75, text out 4.50; US$1 = ₹85. These are `gemini-3.8-live` list prices as reported by public price trackers on 6 Dec 2026; confirm on the Vertex AI pricing page (they are settings in `server/config.js`). Raw runs: `docs/conversation-clean.json`, `docs/conversation-noise10.json`.

**Where the money goes (quiet run):** audio in 37% (Live re-reads the conversation's audio every turn), text in 21% (the instructions are re-read every turn), audio out 18%, thinking and text out 9%, scribe 14%.

**How it gets cheaper:** a shorter system instruction (−15 to −20%), context-window compression already on, running the scribe on a smaller Flash model or only at the end (−10%), and committed-use pricing at volume. Hosting (Cloud Run) is under ₹0.10 per intake at these sizes.

## 2. A clinic's month (model; assumptions marked)
| Item | Value | Basis |
|---|---|---|
| OPD patients per day | 100 | assumption: a mid-size clinic or small hospital OPD |
| Working days per month | 26 | assumption |
| AI cost per intake | ₹5.6 | measured above |
| AI cost per month | **₹14,560** | 100 × 26 × ₹5.6 |
| History-taking time saved per patient | 3 min | assumption to validate: the doctor starts from a 30-second spoken brief instead of asking from zero |
| Doctor time freed per day | 5 hours | 100 × 3 min |
| Price to clinic per intake | ₹15 | proposed; pricing still to be set |
| Gross margin per intake | ₹9.4 (63%) | ₹15 − ₹5.6 |
| Clinic revenue unlocked | ~10 extra consults a day if 30 min of freed time is used for consults | assumption |

What we will validate with the first three partner clinics: real minutes saved per consult, share of patients who complete intake by voice, languages used, and intakes that end in an emergency handoff.

## 3. Value beyond cost
- **Language reach:** one agent handles Hindi, Telugu, Kannada, Tamil, English and code-switched speech without a language menu (all five tested in `docs/LATENCY.md`).
- **Errors reduced:** facts are written by a scribe from the patient's own words and confirmed by read-back before booking; the doctor sees the patient's quote next to the summary.
- **Safety:** red-flag symptoms trigger `raise_emergency` in the same turn, with no further questions.
