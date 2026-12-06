// All settings come from environment variables. Nothing secret lives in the code.
export const config = {
  project: process.env.GCP_PROJECT || process.env.GOOGLE_CLOUD_PROJECT || '',
  location: process.env.GCP_LOCATION || 'asia-south1',
  model: process.env.LIVE_MODEL || 'gemini-3.8-live',
  voice: process.env.LIVE_VOICE || 'Kore',
  port: Number(process.env.PORT || 8080),
  // Prices in US$ per 1M tokens, for the cost meter. Defaults are gemini-3.8-live list prices as reported
  // by several price trackers (Dec 2026); confirm on the Vertex AI pricing page and override by env.
  price: {
    audioIn: Number(process.env.PRICE_AUDIO_IN_PER_M || 3.0),
    audioOut: Number(process.env.PRICE_AUDIO_OUT_PER_M || 12.0),
    textIn: Number(process.env.PRICE_TEXT_IN_PER_M || 0.75),
    textOut: Number(process.env.PRICE_TEXT_OUT_PER_M || 4.5),
  },
  usdInr: Number(process.env.USD_INR || 85),
};
