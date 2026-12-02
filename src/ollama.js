// Ollama cloud: a plain-text summary of what changed on a watched page.
//
// Runs in the main process only, so the API key never reaches the renderer.
// The key is read from OLLAMA_API_KEY, which Electron loads from .env files in
// the app folder (see loadEnv in src/env.js) or from the environment.

const { loadEnv } = require('./env');

const HOST = 'https://ollama.com';
const MODEL = 'glm-5.3-flash';
const TIMEOUT_MS = 45000;
const MAX_CHARS = 6000;

const SUMMARY_PROMPT =
  'You summarize web page monitors. In two short sentences, plain text, ' +
  'explain what changed and why it might matter. No preamble, no markdown.';

function apiKey() {
  loadEnv();
  return String(process.env.OLLAMA_API_KEY || '').trim();
}

function keyPresent() {
  return apiKey().length > 0;
}

function clip(text, limit) {
  const value = String(text == null ? '' : text);
  return value.length > limit ? value.slice(0, limit) : value;
}

/**
 * Ask the model for a short summary of the newly added page text.
 * Returns { ok: true, text } or { ok: false, error }.
 */
async function summarizeChange({ name, url, added }) {
  const key = apiKey();
  if (!key) {
    return { ok: false, error: 'OLLAMA_API_KEY is not set. Add it to the .env file in the app folder.' };
  }

  const content =
    'Page: ' + clip(name || url || 'a watched page', 200) + '\n' +
    'Address: ' + clip(url || '', 300) + '\n' +
    'New text on the page:\n' + clip(added || '', MAX_CHARS);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

  try {
    const response = await fetch(HOST + '/api/chat', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + key,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: MODEL,
        messages: [
          { role: 'system', content: SUMMARY_PROMPT },
          { role: 'user', content: content },
        ],
        stream: false,
        options: { temperature: 0.2 },
      }),
      signal: controller.signal,
    });

    const body = await response.json().catch(() => ({}));

    if (!response.ok) {
      const detail = body && body.error ? String(body.error) : 'HTTP ' + response.status;
      if (response.status === 401) return { ok: false, error: 'Ollama rejected the API key (401): ' + detail };
      if (response.status === 402) return { ok: false, error: 'Ollama needs usage credits (402): ' + detail };
      if (response.status === 404) return { ok: false, error: 'Model "' + MODEL + '" was not found (404): ' + detail };
      if (response.status === 429) return { ok: false, error: 'Ollama usage limit reached (429): ' + detail };
      return { ok: false, error: 'Ollama request failed (' + response.status + '): ' + detail };
    }

    const text = String((body && body.message && body.message.content) || '').trim();
    if (!text) return { ok: false, error: 'Ollama returned an empty reply.' };
    return { ok: true, text: text.slice(0, 1200) };
  } catch (err) {
    if (err && err.name === 'AbortError') return { ok: false, error: 'Ollama did not answer within 45 seconds.' };
    return { ok: false, error: 'Could not reach Ollama: ' + (err && err.message ? err.message : 'unknown error') };
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { summarizeChange, keyPresent, MODEL, HOST };
