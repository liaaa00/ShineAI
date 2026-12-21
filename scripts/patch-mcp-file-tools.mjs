import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Fix upstream rebrand mismatches in AgentMCPServer.js and AgentMCPServerPathGuard-B4oe9EWb.js:
// - PathGuard `ja` (which feeds Prototype `qa` / `applyPrototypeSessionGuards` and
//   `PROTOTYPE_MCP_FILE_WRITE_TOOLS`) only listed legacy `spectrai_*` names while the prompt
//   and schema advertised `shineai_*`, causing `Unknown method: shineai_write_file` and
//   leaving `shineai_*` file-write tools unblocked in Prototype mode.
// - `spectrai_create_file`, `spectrai_delete_file`, `spectrai_capabilities`, and
//   `spectrai_invoke` were still used in tool definitions, delete dispatch, and the direct-
//   exposure set `J`, while the bridge in `src/main/index.js` handles `shineai_*`.
// - Built-in server display label still said `SpectrAI 内置工具`.
// Normalize both canonical `shineai_*` and legacy `spectrai_*` onto canonical handlers.

const LEGACY_GUARD_SUFFIX =
  '\n/* shine-mcp-file-tools-guard */exports.PROTOTYPE_MCP_FILE_WRITE_TOOLS=require("../extensions/mcp-file-tools.cjs").mergeFileWriteTools(exports.PROTOTYPE_MCP_FILE_WRITE_TOOLS);\n';

const MARKER_GUARD_JA = '/* shine-mcp-file-tools-ja */';
const MARKER_GUARD_SERVER_NAME = '/* shine-mcp-guard-server-name */';
const MARKER_SET = '/* shine-mcp-file-tools-set */';
const MARKER_NORM_ALL = '/* shine-mcp-builtin-tools-norm */';
const MARKER_BRIDGE_NORM = '/* shine-mcp-bridge-norm */';
const MARKER_CREATE_DEF = '/* shine-mcp-create-def */';
const MARKER_DELETE_DEF = '/* shine-mcp-delete-def */';
const MARKER_DELETE_CASE = '/* shine-mcp-delete-case */';
const MARKER_BUTLER_CAP = '/* shine-mcp-butler-cap-def */';
const MARKER_BUTLER_CAP_HINT = '/* shine-mcp-butler-cap-hint */';
const MARKER_BUTLER_INVOKE = '/* shine-mcp-butler-invoke-def */';
const MARKER_DIRECT_SET = '/* shine-mcp-direct-set */';
const MARKER_SERVER_NAME = '/* shine-mcp-server-name */';

function replaceUnique(source, from, to, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  if (source.indexOf(from) === -1 || source.indexOf(from) !== source.lastIndexOf(from)) {
    throw new Error(`MCP file tools anchor changed: ${label}`);
  }
  return { source: source.replace(from, () => to), changed: true };
}

function replaceAnyUnique(source, candidates, marker, label) {
  if (source.includes(marker)) return { source, changed: false };
  for (const [from, to] of candidates) {
    if (source.indexOf(from) !== -1 && source.indexOf(from) === source.lastIndexOf(from)) {
      return { source: source.replace(from, () => to), changed: true };
    }
  }
  throw new Error(`MCP file tools anchor changed: ${label}`);
}

export function patchAgentMcpFileToolsSource(source) {
  let next = source;
  let changed = false;

  const patches = [
    [
      `const q=new Set(r['PROTOTYP'+_0x46637a(0x14bf)+'LE_WRITE'+_0x46637a(0x135d)]),`,
      `const q=new Set(require("../extensions/mcp-file-tools.cjs").mergeFileWriteTools(r['PROTOTYP'+_0x46637a(0x14bf)+'LE_WRITE'+_0x46637a(0x135d)])),${MARKER_SET}`,
      MARKER_SET,
      'AgentMCPServer q file-write tool set',
    ],
    [
      `{'name':_0x1b438b(0x1328)+'_create_'+_0x1b438b(0x310),'description':_0x3dc555['FLVgv']`,
      `{'name':${MARKER_CREATE_DEF}"shineai_create_file",'description':_0x3dc555['FLVgv']`,
      MARKER_CREATE_DEF,
      'AgentMCPServer shineai_create_file tool definition',
    ],
    [
      `{'name':_0x3dc555[_0x1b438b(0x85f)],'description':_0x3dc555[_0x1b438b(0xc69)]`,
      `{'name':${MARKER_DELETE_DEF}"shineai_delete_file",'description':_0x3dc555[_0x1b438b(0xc69)]`,
      MARKER_DELETE_DEF,
      'AgentMCPServer shineai_delete_file tool definition',
    ],
    [
      `case _0xb61a5b(0x1328)+_0xb61a5b(0x5c8)+'file':{if(!a['existsSy'+'nc'](_0x59a633))`,
      `case ${MARKER_DELETE_CASE}"shineai_delete_file":case _0xb61a5b(0x1328)+_0xb61a5b(0x5c8)+'file':{if(!a['existsSy'+'nc'](_0x59a633))`,
      MARKER_DELETE_CASE,
      'AgentMCPServer shineai_delete_file switch case',
    ],
    [
      `{'name':_0x46637a(0x1328)+'_capabil'+_0x46637a(0x434),'description':'搜索\\x20Spect'+'rAI\\x20软件本身'`,
      `{'name':${MARKER_BUTLER_CAP}"shineai_capabilities",'description':"搜索 ShineAI 软件本身"`,
      MARKER_BUTLER_CAP,
      'AgentMCPServer shineai_capabilities tool definition',
    ],
    [
      `'风险级别。先搜再'+_0x46637a(0x1535)+_0x46637a(0x967)+_0x46637a(0x5a5)`,
      `'风险级别。先搜再'+${MARKER_BUTLER_CAP_HINT}"调 shineai_invoke。结果已精简，"`,
      MARKER_BUTLER_CAP_HINT,
      'AgentMCPServer shineai_capabilities description hint',
    ],
    [
      `{'name':_0x46637a(0x1328)+'_invoke','description':_0x46637a(0x578)+_0x46637a(0x117d)+_0x46637a(0x2c2)+'\\x20返回的某个软件'`,
      `{'name':${MARKER_BUTLER_INVOKE}"shineai_invoke",'description':"调用 shineai_capabilities 返回的某个软件"`,
      MARKER_BUTLER_INVOKE,
      'AgentMCPServer shineai_invoke tool definition',
    ],
    [
      `'serverName':_0x1b438b(0x1379)+'\\x20内置工具'`,
      `'serverName':${MARKER_SERVER_NAME}"ShineAI 内置工具"`,
      MARKER_SERVER_NAME,
      'AgentMCPServer built-in serverName label',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  // Upgrade _0x4a7fc1 tool name normalization (covers both file tools and butler tools).
  {
    const res = replaceAnyUnique(
      next,
      [
        [
          `/* shine-mcp-file-tools-norm */_0x1bb54f=require("../extensions/mcp-file-tools.cjs").normalizeBuiltinFileToolName(_0x1bb54f);`,
          `${MARKER_NORM_ALL}_0x1bb54f=require("../extensions/mcp-file-tools.cjs").normalizeBuiltinToolName(_0x1bb54f);`,
        ],
        [
          `async function _0x4a7fc1(_0x1bb54f,_0x468723){const _0x2e02b1=_0x1b438b,`,
          `async function _0x4a7fc1(_0x1bb54f,_0x468723){${MARKER_NORM_ALL}_0x1bb54f=require("../extensions/mcp-file-tools.cjs").normalizeBuiltinToolName(_0x1bb54f);const _0x2e02b1=_0x1b438b,`,
        ],
      ],
      MARKER_NORM_ALL,
      'AgentMCPServer builtin tool name normalization',
    );
    next = res.source;
    if (res.changed) changed = true;
  }

  // Clean up any earlier destructuring rewrite so the gateway-envelope wrapper stays verbatim.
  const prevCallNorm = `{name:shineRawToolName,arguments:shineRawArgs}=_0x17db0e[_0x1d3231(0xb15)],/* shine-mcp-call-norm */_0x56dd89=require("../extensions/mcp-file-tools.cjs").normalizeBuiltinToolName(shineRawToolName),`;
  if (next.includes(prevCallNorm)) {
    next = next.replace(prevCallNorm, `{name:_0x56dd89,arguments:shineRawArgs}=_0x17db0e[_0x1d3231(0xb15)],`);
    changed = true;
  }

  // Normalize bridge method names inside `we(...)` so direct legacy `spectrai_*` calls
  // (e.g. `spectrai_capabilities` / `spectrai_invoke`) route to canonical `shineai_*` bridge handlers.
  {
    const res = replaceUnique(
      next,
      `function we(_0xed80f3,_0x282526,_0xf774b8){const _0x4adaea=_0x46637a,`,
      `function we(_0xed80f3,_0x282526,_0xf774b8){${MARKER_BRIDGE_NORM}_0xed80f3=require("../extensions/mcp-file-tools.cjs").normalizeBuiltinToolName(_0xed80f3);const _0x4adaea=_0x46637a,`,
      MARKER_BRIDGE_NORM,
      'AgentMCPServer bridge request tool normalization',
    );
    next = res.source;
    if (res.changed) changed = true;
  }

  // Wrap direct-exposure allowlist J = new Set([...]) with mergeDirectBuiltinTools([...])
  // so canonical shineai_* file and butler tools are directly exposed alongside legacy names.
  if (!next.includes(MARKER_DIRECT_SET)) {
    const openFrom = `,J=new Set([`;
    const closeFrom = `_0x46637a(0x1328)+'_capabil'+'ities',_0x46637a(0x1328)+_0x46637a(0x8ea)]),Y=new Set([`;
    const openIdx = next.indexOf(openFrom);
    const closeIdx = next.indexOf(closeFrom);
    if (
      openIdx === -1 ||
      openIdx !== next.lastIndexOf(openFrom) ||
      closeIdx === -1 ||
      closeIdx !== next.lastIndexOf(closeFrom) ||
      closeIdx <= openIdx
    ) {
      throw new Error('MCP file tools anchor changed: AgentMCPServer direct-exposure set J');
    }
    const openTo = `,J=new Set(${MARKER_DIRECT_SET}require("../extensions/mcp-file-tools.cjs").mergeDirectBuiltinTools([`;
    const closeTo = `_0x46637a(0x1328)+'_capabil'+'ities',_0x46637a(0x1328)+_0x46637a(0x8ea)])),Y=new Set([`;
    next =
      next.slice(0, openIdx) +
      openTo +
      next.slice(openIdx + openFrom.length, closeIdx) +
      closeTo +
      next.slice(closeIdx + closeFrom.length);
    changed = true;
  }

  return { source: next, changed };
}

export function patchPathGuardFileToolsSource(source) {
  let next = source;
  let changed = false;

  // Remove old EOF-only workaround now that `ja` itself is patched at declaration time
  // (covering `ja`, Prototype `qa`/`applyPrototypeSessionGuards`, and `PROTOTYPE_MCP_FILE_WRITE_TOOLS`).
  if (next.includes(LEGACY_GUARD_SUFFIX)) {
    next = next.replace(LEGACY_GUARD_SUFFIX, '');
    changed = true;
  }

  const patches = [
    [
      `ja=[aU(0x75e)+aU(0x7b3)+'le',aU(0x75e)+aU(0xfe2)+'ile',aU(0x75e)+'_create_'+'file',aU(0x75e)+aU(0xf3a)+aU(0xf37),aU(0x689)+aU(0x10f5)],qa=[`,
      `ja=${MARKER_GUARD_JA}require("../extensions/mcp-file-tools.cjs").mergeFileWriteTools([aU(0x75e)+aU(0x7b3)+'le',aU(0x75e)+aU(0xfe2)+'ile',aU(0x75e)+'_create_'+'file',aU(0x75e)+aU(0xf3a)+aU(0xf37),aU(0x689)+aU(0x10f5)]),qa=[`,
      MARKER_GUARD_JA,
      'PathGuard ja file-write tools declaration',
    ],
    [
      `'server_id':ga,'server_name':oq(0x76a)+oq(0xffb),`,
      `'server_id':ga,'server_name':${MARKER_GUARD_SERVER_NAME}"ShineAI 内置工具",`,
      MARKER_GUARD_SERVER_NAME,
      'PathGuard built-in server_name label',
    ],
  ];

  for (const [from, to, marker, label] of patches) {
    const res = replaceUnique(next, from, to, marker, label);
    next = res.source;
    if (res.changed) changed = true;
  }

  return { source: next, changed };
}

export function patchMcpFileTools() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const agentMcpPath = path.join(root, 'src/main/agent/AgentMCPServer.js');
  const guardPath = path.join(root, 'src/main/chunks/AgentMCPServerPathGuard-B4oe9EWb.js');

  const agentRes = patchAgentMcpFileToolsSource(fs.readFileSync(agentMcpPath, 'utf8'));
  if (agentRes.changed) fs.writeFileSync(agentMcpPath, agentRes.source);

  const guardRes = patchPathGuardFileToolsSource(fs.readFileSync(guardPath, 'utf8'));
  if (guardRes.changed) fs.writeFileSync(guardPath, guardRes.source);

  return agentRes.changed || guardRes.changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  console.log(patchMcpFileTools() ? 'patched MCP built-in file tools' : 'already patched');
}
