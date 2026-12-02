// Sends one real request to Ollama through the app's module and prints the
// reply. Run with: node test/ollama-test.js

const { summarizeChange, keyPresent, MODEL, HOST } = require('../src/ollama');

async function main() {
  if (!keyPresent()) {
    console.error('OLLAMA_API_KEY is not set. Add it to the .env file in the app folder and run this again.');
    process.exitCode = 1;
    return;
  }

  console.log('POST ' + HOST + '/api/chat with model ' + MODEL);
  const result = await summarizeChange({
    name: 'Ollama connection test',
    url: 'https://example.com',
    added: 'The maintenance window on Saturday was moved from 02:00 to 04:00 UTC.',
  });

  if (!result.ok) {
    console.error('FAILED: ' + result.error);
    process.exitCode = 1;
    return;
  }

  console.log('REPLY: ' + result.text);
}

main();
