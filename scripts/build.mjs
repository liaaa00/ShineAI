import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDev } from './build-dev.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'out');
const clean = process.argv.includes('--clean');

// The only replaced directory is the generated output immediately below the project root.
if (path.dirname(output) !== root || path.basename(output) !== 'out' || fs.lstatSync(root).isSymbolicLink()) {
  throw new Error('Invalid build root');
}
if (fs.existsSync(output) && fs.lstatSync(output).isSymbolicLink()) {
  throw new Error('Refusing to replace linked output');
}
if (clean) {
  fs.rmSync(output, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

const result = buildDev(root);
console.log(`Built ${result.files} files (${result.copied} updated, ${result.removed} removed); SHA-256 ${result.fingerprint}`);
