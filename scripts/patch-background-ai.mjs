import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function once(source, before, after, label) {
  if (source.includes(after)) return source;
  const parts = source.split(before);
  if (parts.length !== 2) {
    throw new Error(`Background AI anchor mismatch (${label}): found ${parts.length - 1}`);
  }
  return parts[0] + after + parts[1];
}

export function patchBackgroundAiMain(source) {
  let out = source;

  // 1. Avoid /v1/v1/messages when a Claude-compatible provider baseUrl already ends with /v1.
  out = once(
    out,
    `a0j=a0f?a0g+("/v1/messages"):a0g+("/chat/completions")`,
    `a0j=a0f?(/\\/v1$/i.test(a0g)?a0g+"/messages":a0g+"/v1/messages"):a0g+("/chat/completions")`,
    'LLMService claude /v1/messages dedup'
  );

  // 2. Cap background ai-rename latency at 25s (instead of 120s default).
  out = once(
    out,
    `{'maxTokens':0x200,'temperature':0.3,'caller':"ai-rename",'sessionId':a03}`,
    `{'maxTokens':0x200,'temperature':0.3,'caller':"ai-rename",'sessionId':a03,'timeoutMs':25000}`,
    'ai-rename timeout cap'
  );

  // 3. Cap background session-memory-summary latency at 30s and forward timeoutMs to summarizeText.
  out = once(
    out,
    `{'caller':"session-memory-summary",'maxTokens':0x320,'temperature':0.1}`,
    `{'caller':"session-memory-summary",'maxTokens':0x320,'temperature':0.1,'timeoutMs':30000}`,
    'session-memory-summary timeout cap'
  );

  out = once(
    out,
    `a05["summarizeText"](a02,a03['filter'](a07=>'system'===a07["role"]||"user"===a07["role"]||"assistant"===a07['role']),{'maxTokens':a04["maxTokens"],'temperature':a04["temperature"],'caller':a04["caller"]})`,
    `a05["summarizeText"](a02,a03['filter'](a07=>'system'===a07["role"]||"user"===a07["role"]||"assistant"===a07['role']),{'maxTokens':a04["maxTokens"],'temperature':a04["temperature"],'caller':a04["caller"],'timeoutMs':a04["timeoutMs"]})`,
    'invokeLLM forward timeoutMs'
  );

  return out;
}

export function patchBackgroundAiFiles() {
  const file = path.join(root, 'src/main/index.js');
  const source = fs.readFileSync(file, 'utf8');
  const next = patchBackgroundAiMain(source);
  if (next !== source) fs.writeFileSync(file, next, 'utf8');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  patchBackgroundAiFiles();
  console.log('Applied background AI speedup patches');
}
