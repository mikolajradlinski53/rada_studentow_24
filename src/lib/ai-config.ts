import 'server-only';

/**
 * Where the AI assistant and transcription run. Either a self-hosted
 * OpenAI-compatible server (LLM_API_URL / WHISPER_API_URL, see docs/ai-selfhost.md)
 * or, with just GROQ_API_KEY, Groq's hosted endpoints (free tier, OpenAI-compatible)
 * for both. Explicit LLM_* / WHISPER_* variables always win.
 */
const GROQ = process.env.GROQ_API_KEY;

export function llmConfig() {
  const url = process.env.LLM_API_URL || (GROQ ? 'https://api.groq.com/openai/v1/chat/completions' : '');
  if (!url) return null;
  return {
    url,
    token: process.env.LLM_API_TOKEN || (process.env.LLM_API_URL ? '' : GROQ) || '',
    model: process.env.LLM_MODEL || (process.env.LLM_API_URL ? 'llama3.1' : 'llama-3.3-70b-versatile'),
  };
}

export function whisperConfig() {
  const url = process.env.WHISPER_API_URL || (GROQ ? 'https://api.groq.com/openai/v1/audio/transcriptions' : '');
  if (!url) return null;
  return {
    url,
    token: process.env.WHISPER_API_TOKEN || (process.env.WHISPER_API_URL ? '' : GROQ) || '',
    model: process.env.WHISPER_MODEL || (process.env.WHISPER_API_URL ? 'whisper-1' : 'whisper-large-v3-turbo'),
  };
}

/** Outside company the text / recording is sent to; null for a self-hosted server. */
const processor = (cfg: { url: string } | null) => (cfg && new URL(cfg.url).hostname.endsWith('groq.com') ? 'Groq' : null);
export const aiProcessor = () => processor(llmConfig());
export const transcribeProcessor = () => processor(whisperConfig());

export const aiEnabled = () => llmConfig() !== null;
export const transcribeEnabled = () => whisperConfig() !== null;
