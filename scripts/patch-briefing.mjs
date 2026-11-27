// Rewrites the daily-brief builder so a briefing names real work instead of
// auto-generated placeholders, and stops reporting idle sessions as tasks that
// need the user.
//
// Two defects were visible in the shipped build:
//   1. Every `waiting_input` session was listed under "需要你处理". A session that
//      finished its turn and is idle is waiting for a *new* message, not for
//      permission; listing it produced permanent fake todos.
//   2. The line printed `session.name`, which the auto-namer fills with
//      "新会话 13:48:10". The briefing therefore read like a list of timestamps.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const file = path.join(root, 'src/main/index.js');

export function patchBriefing() {
let source = fs.readFileSync(file, 'utf8');

const START = 'a0i=function(a0j,a0k,a0l){';
const END = '}(a0g,a0h,a0f)';

// Idempotency first: once rewritten, the builder starts from a different shape and
// the original START marker no longer matches.
if (source.includes('a0w=a0x||null')) return { changed: false };
const start = source.indexOf(START);
if (start < 0) throw new Error('briefing builder not found');
const end = source.indexOf(END, start);
if (end < 0) throw new Error('briefing builder end not found');

// The replacement keeps the minified call shape (`a0i=...(...)`) so the
// surrounding bootstrap does not need to change.
const replacement = [
  'a0i=function(a0j,a0k,a0l){const bXO=bXN,',
  // Sessions the user asked to hide stay hidden.
  'a0m=a0j["filter"](Sae),',
  'a0n=new Set(a0m["map"](a0s=>a0s["id"])),',
  // Resolve each entry to a human title; sessions with no usable title and no
  // first message are dropped rather than shown as an id or a placeholder.
  'a0u=a0s=>{const a0v=Aae(a0s);return a0v?{...a0s,"name":a0v}:null;},',
  // Blocked on the user means blocked on the user: the statuses in Rq, or a live
  // detection. "waiting_input"/"idle" are excluded on purpose.
  'a0o=a0m["filter"](a0s=>Rq["has"](a0s["status"])||!!a0s["needsAttention"])["map"](a0u)["filter"](Boolean),',
  'a0p=a0m["filter"](a0s=>"running"===a0s["status"])["map"](a0u)["filter"](Boolean),',
  'a0q=a0k["filter"](a0s=>"completed"===a0s["status"]&&!a0n["has"](a0s["id"])&&a0s["endedAt"]&&new Date(a0s["endedAt"])["getTime"]()>=a0l&&Sae(a0s))["map"](a0u)["filter"](Boolean),',
  'a0r=[Iae("需要你处理",a0o),Iae("已完成",a0q),Iae("运行中",a0p)]["filter"](Boolean);',
  'return 0x0===a0r["length"]?null:"📋 每日简报\\n\\n"+a0r["join"]("\\x0a\\x0a");',
  END,
].join('');

source = source.slice(0, start) + replacement + source.slice(end + END.length);

// The formatter must format the entry's display name, so the caller passes the
// resolved title in `name`; the shape stays identical.
if (!/function Iae\(/.test(source)) throw new Error('formatter missing after patch');

fs.writeFileSync(file, source);
return { changed: true };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(patchBriefing().changed ? 'briefing builder rewritten' : 'briefing already current');
}
