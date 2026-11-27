import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const stamp = s => [s.size, s.mtimeNs, s.ctimeNs, s.ino].join(':');
function stat(file) {
  const s = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (s && !(s.isDirectory() || s.isFile())) throw Error(`Unsupported entry: ${file}`);
  return s;
}
function save(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, value, {flag:'wx'});
  try { fs.renameSync(tmp, file); } finally { fs.rmSync(tmp, {force:true}); }
}
export function buildDev(root = project) {
  const src = path.join(root, 'src'), out = path.join(root, 'out'), artifacts = path.join(root, 'artifacts');
  for (const dir of [root, src, out, artifacts]) stat(dir);
  fs.mkdirSync(out, {recursive:true});
  fs.mkdirSync(artifacts, {recursive:true});
  const cacheFile = path.join(artifacts, 'dev-sync-cache.json');
  const manifestFile = path.join(artifacts, 'build-manifest.json');
  stat(cacheFile); stat(manifestFile);
  let cached = new Map();
  try { cached = new Map(JSON.parse(fs.readFileSync(cacheFile, 'utf8'))); } catch {}
  const next = new Map(), files = [];
  let copied = 0, removed = 0;
  function remove(file) {
    stat(file);
    fs.rmSync(file, {recursive:true, force:true});
    removed++;
  }
  function visit(rel) {
    const source = path.join(src, rel), target = path.join(out, rel);
    const names = fs.readdirSync(source).sort((a,b) => a.localeCompare(b));
    const expected = new Set(names);
    for (const name of fs.readdirSync(target)) if (!expected.has(name)) remove(path.join(target,name));
    for (const name of names) {
      const key = rel ? `${rel}/${name}` : name;
      const from = path.join(src,key), to = path.join(out,key);
      const s = stat(from);
      let d = stat(to);
      if (d && d.isDirectory() !== s.isDirectory()) { remove(to); d = undefined; }
      if (s.isDirectory()) {
        if (!d) fs.mkdirSync(to);
        visit(key);
        continue;
      }
      const sourceStamp = stamp(s), old = cached.get(key);
      let sha256 = old?.sha256;
      if (!d || old?.source !== sourceStamp || old.target !== stamp(d) || !/^[0-9a-f]{64}$/.test(sha256)) {
        const bytes = fs.readFileSync(from);
        sha256 = digest(bytes);
        if (!d || d.size !== s.size || !bytes.equals(fs.readFileSync(to))) {
          save(to, bytes);
          fs.chmodSync(to, Number(s.mode & 0o777n));
          copied++;
        }
        d = stat(to);
      }
      next.set(key, {source:sourceStamp, target:stamp(d), sha256});
      files.push({path:key, sha256});
    }
  }
  visit('');
  const fingerprint = digest(JSON.stringify(files));
  save(manifestFile, JSON.stringify({files,fingerprint}, null, 2)+'\n');
  save(cacheFile, JSON.stringify([...next]));
  return {files:files.length, copied, removed, fingerprint};
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(buildDev());
