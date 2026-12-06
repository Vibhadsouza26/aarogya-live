// A thin client for the Gemini Live API on Vertex AI (BidiGenerateContent over WebSocket).
// Auth is a short-lived OAuth token from Application Default Credentials, so it runs the same
// on a laptop (gcloud ADC) and on Cloud Run (the service account), and never reaches the browser.
import WebSocket from 'ws';
import { GoogleAuth } from 'google-auth-library';
import { execSync } from 'node:child_process';
import { config } from './config.js';

const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] });

export async function accessToken() {
  try {
    const client = await auth.getClient();
    const t = await client.getAccessToken();
    return typeof t === 'string' ? t : t.token;
  } catch (e) {
    // Local development without ADC: fall back to the gcloud CLI's signed-in user.
    try { return execSync('gcloud auth print-access-token', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { throw e; }
  }
}

export async function resolveProject() {
  if (config.project) return config.project;
  try { return await auth.getProjectId(); } catch (e) {
    try { return execSync('gcloud config get-value project', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch { throw e; }
  }
}

/**
 * Open a Live session. Resolves once the server has sent setupComplete.
 * handlers: { onMessage(msg), onClose(code, reason) }
 */
export async function openLive({ systemInstruction, tools, voice = config.voice, handlers, extraSetup = {}, languageCode = null, transcriptionLanguages = null }) {
  const project = await resolveProject();
  const token = await accessToken();
  const host = `${config.location}-aiplatform.googleapis.com`;
  const url = `wss://${host}/ws/google.cloud.aiplatform.v1.LlmBidiService/BidiGenerateContent`;
  const ws = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } });
  const model = `projects/${project}/locations/${config.location}/publishers/google/models/${config.model}`;

  const setup = {
    setup: {
      model,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } }, ...(languageCode ? { languageCode } : {}) },
      },
      systemInstruction: { parts: [{ text: systemInstruction }] },
      tools: tools?.length ? [{ functionDeclarations: tools }] : undefined,
      inputAudioTranscription: transcriptionLanguages?.length ? { languageCodes: transcriptionLanguages } : {},
      outputAudioTranscription: {},
      contextWindowCompression: { triggerTokens: 20000, slidingWindow: { targetTokens: 4000 } },
      ...extraSetup,
    },
  };

  return new Promise((resolve, reject) => {
    let ready = false;
    const fail = (e) => { if (!ready) reject(e); };
    ws.on('open', () => ws.send(JSON.stringify(setup)));
    ws.on('message', (buf) => {
      let msg;
      try { msg = JSON.parse(buf.toString()); } catch { return; }
      if (!ready && (msg.setupComplete || msg.setup_complete)) {
        ready = true;
        resolve(session);
        return;
      }
      handlers?.onMessage?.(msg);
    });
    ws.on('close', (code, reason) => {
      fail(new Error(`Live closed before setup: ${code} ${reason}`));
      handlers?.onClose?.(code, reason.toString());
    });
    ws.on('error', fail);

    const session = {
      model: config.model,
      location: config.location,
      sendAudio(pcm16) {
        if (ws.readyState !== 1) return;
        ws.send(JSON.stringify({ realtimeInput: { audio: { data: Buffer.from(pcm16).toString('base64'), mimeType: 'audio/pcm;rate=16000' } } }));
      },
      sendAudioEnd() { if (ws.readyState === 1) ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } })); },
      sendText(text) { if (ws.readyState === 1) ws.send(JSON.stringify({ realtimeInput: { text } })); },
      sendToolResponse(functionResponses) { if (ws.readyState === 1) ws.send(JSON.stringify({ toolResponse: { functionResponses } })); },
      close() { try { ws.close(); } catch {} },
    };
  });
}

// Normalise snake_case / camelCase server messages into one shape.
export function pick(o, ...keys) { for (const k of keys) if (o && o[k] !== undefined) return o[k]; return undefined; }
