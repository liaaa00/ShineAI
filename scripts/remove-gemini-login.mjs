import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function once(source, from, to, label) {
  if (!source.includes(from)) return source; // already patched
  if (source.split(from).length !== 2) throw new Error('Gemini removal anchor ambiguous: ' + label);
  return source.replace(from, to);
}

// Cut a balanced-brace function starting at `signature` (the signature must end
// with the opening brace of the body).
function cutFunction(source, signature, label) {
  const start = source.indexOf(signature);
  if (start < 0) return source; // already removed
  const bodyStart = start + signature.length - 1;
  let depth = 0;
  for (let i = bodyStart; i < source.length; i += 1) {
    const c = source[i];
    if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(0, start) + source.slice(i + 1);
    }
  }
  throw new Error('Gemini removal could not close function: ' + label);
}

// Official 1.0.9 dropped Gemini OAuth (Google sign-in) entirely; only the
// API-key based Gemini protocol remains, so the CLI sign-in helper and its two
// IPC channels go away. No provider behaviour is lost: a Gemini provider still
// works through its API key like every other HTTP-based adapter.
export function removeGeminiLogin() {
  const mainFile = path.join(root, 'src/main/index.js');
  let main = fs.readFileSync(mainFile, 'utf8');

  // 1. The CLI sign-in launcher, reachable only from the removed channel.
  main = cutFunction(main, 'async function CV(a02,a03={}){', 'gemini sign-in launcher');

  // 2. Both IPC handlers. The status probe only reads ~/.gemini/oauth_creds.json,
  //    which nothing can create any more.
  main = once(
    main,
    'r["ipcMain"]["handle"]("provider:gemini-login",async()=>CV(a03["getProvider"]("gemini-cli")||ks)),r["ipcMain"]["handle"]("provider:gemini-login-status",async()=>{',
    'r["ipcMain"]["handle"]("provider:gemini-login-status",async()=>{',
    'gemini login handler'
  );
  {
    // Remove the status handler body by locating its full statement.
    const marker = 'r["ipcMain"]["handle"]("provider:gemini-login-status",async()=>{';
    const start = main.indexOf(marker);
    if (start >= 0) {
      let depth = 0, began = false, end = -1;
      for (let i = start; i < main.length; i += 1) {
        const c = main[i];
        if (c === '{') { depth += 1; began = true; }
        else if (c === '}') {
          depth -= 1;
          if (began && depth === 0) { end = i; break; }
        }
      }
      if (end < 0) throw new Error('Gemini removal could not close status handler');
      // Consume the trailing ")," that closes the handle() call.
      let tail = end + 1;
      if (main.slice(tail, tail + 2) === '),') tail += 2;
      main = main.slice(0, start) + main.slice(tail);
    }
  }

  // 3. Drop the probe entries from the documented IPC surface.
  main = main.replace(
    "{'api':\"provider.geminiLogin\",'channel':\"provider:gemini-login\",'params':'','argNames':[],'doc':\"启动 Gemini 登录流程（Google OAuth）\"},",
    ''
  );
  main = main.replace(
    "{'api':\"provider.geminiLoginStatus\",'channel':\"provider:gemini-login-status\",'params':'','argNames':[],'doc':\"检查 Gemini 登录状态\"},",
    ''
  );
  fs.writeFileSync(mainFile, main);

  // 4. Preload: channel constants, the allowlist entries and the bridge methods.
  const preloadFile = path.join(root, 'src/preload/index.js');
  let preload = fs.readFileSync(preloadFile, 'utf8');
  preload = preload
    .replace(/\n\s*\/\*\* 启动 Gemini 登录流程（调用 gemini login，打开浏览器 Google OAuth） \*\/\n\s*PROVIDER_GEMINI_LOGIN: "provider:gemini-login",/, '')
    .replace(/\n\s*\/\*\* 检查 Gemini 登录状态 \*\/\n\s*PROVIDER_GEMINI_LOGIN_STATUS: "provider:gemini-login-status",/, '')
    .replace(/\n\s*IPC\.PROVIDER_GEMINI_LOGIN,\n/, '\n')
    .replace(/\n\s*IPC\.PROVIDER_GEMINI_LOGIN_STATUS,\n/, '\n')
    .replace(/\n\s*\/\*\* 启动 Gemini 登录流程（Google OAuth） \*\/\n\s*geminiLogin: \(\) => electron\.ipcRenderer\.invoke\(IPC\.PROVIDER_GEMINI_LOGIN\),/, '')
    .replace(/\n\s*\/\*\* 检查 Gemini 登录状态 \*\/\n\s*geminiLoginStatus: \(\) => electron\.ipcRenderer\.invoke\(IPC\.PROVIDER_GEMINI_LOGIN_STATUS\),/, '');
  fs.writeFileSync(preloadFile, preload);

  // 5. Renderer: the OAuth state, the status loader branch, the status selector
  //    branch and the sign-in branch.
  const rendererFile = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  let ui = fs.readFileSync(rendererFile, 'utf8');
  ui = once(
    ui,
    '  const [geminiLoginStatus, setGeminiLoginStatus] = reactExports.useState(null);\n',
    '',
    'gemini oauth state'
  );
  ui = once(
    ui,
    `        case "gemini-headless": {
          const next2 = await window.shineAI.provider.geminiLoginStatus();
          setGeminiLoginStatus(next2);
          break;
        }
`,
    '',
    'gemini status loader'
  );
  ui = once(
    ui,
    `      case "gemini-headless":
        return geminiLoginStatus;
`,
    '',
    'gemini status selector'
  );
  // The IPC constant block can live in the renderer bundle too.
  ui = ui
    .replace(/\n\s*\/\*\* 启动 Gemini 登录流程（调用 gemini login，打开浏览器 Google OAuth） \*\/\n\s*PROVIDER_GEMINI_LOGIN: "provider:gemini-login",/, '')
    .replace(/\n\s*\/\*\* 检查 Gemini 登录状态 \*\/\n\s*PROVIDER_GEMINI_LOGIN_STATUS: "provider:gemini-login-status",/, '');
  ui = once(
    ui,
    `        case "gemini-headless": {
          const result2 = await window.shineAI.provider.geminiLogin();
          if (!result2.success) {
            setGeminiLoginStatus({ loggedIn: false, message: result2.error || t2("providerManager.loginFailed") });
            return;
          }
          await loadOAuthStatus("gemini-headless");
          return;
        }
`,
    '',
    'gemini sign-in branch'
  );
  ui = ui.replace('activeAdapterType, claudeLoginStatus, codexLoginStatus, geminiLoginStatus, selectedProvider', 'activeAdapterType, claudeLoginStatus, codexLoginStatus, selectedProvider');
  fs.writeFileSync(rendererFile, ui);

  // 6. The helper chunk has no remaining referent.
  const chunk = path.join(root, 'src/main/chunks/GeminiAuthHelper-CzG7LVeF.js');
  if (fs.existsSync(chunk)) fs.rmSync(chunk);

  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) removeGeminiLogin();
