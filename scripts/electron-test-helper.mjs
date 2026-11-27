import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { _electron } = createRequire(path.join(root, '.runtime/package.json'))('playwright-core');
export async function waitForStartupHandoff(page,timeout=40000) {
  // This bundled Playwright version treats an async waitForFunction predicate
  // as truthy before its IPC promise resolves. Explicitly await each snapshot.
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline){
    if(!await page.evaluate(async()=>!!(await window.development?.startup?.launchContext?.())?.pending))return;
    await page.waitForTimeout(100);
  }
  throw Error('Opening did not release the workbench');
}
export async function completeOnboarding(page) {
  await waitForStartupHandoff(page);
  // The optional opening deliberately makes the workbench inert until its
  // cinematic handoff. Never force clicks through that modal surface.
  await page.locator('#shine-startup').waitFor({ state: 'detached', timeout: 35000 });
  // Fresh profiles render the wizard asynchronously after the bridge is ready.
  const checkbox = page.locator('[data-onboarding-wizard-container] input[type=checkbox]').first();
  await checkbox.waitFor({ state: 'visible', timeout: 30000 });
  await checkbox.check({ force: true });
  // The risk step has one primary continue button. Its label follows the OS
  // locale (Mac CI starts in English), so do not tie navigation to Chinese text.
  await page.locator('[data-onboarding-wizard-container][data-wizard-step="risk"]').getByRole('button').last().click();
  await page.locator('[data-onboarding-wizard-container]').waitFor({ state: 'hidden', timeout: 30000 });
}
export async function openIsolatedDevApp(dataDir, ports, extraEnv = {}) {
  const home = path.join(dataDir, 'home');
  const appData = path.join(home, 'app-data');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(appData, { recursive: true });
  const launcher = path.join(dataDir, 'test-launch.cjs');
  const timingProbe = extraEnv.SHINEAI_TEST_WINDOW_TIMING === '1' ? `
    globalThis.__testWindowShown = new Map();
    app.on('browser-window-created', (_event, win) => {
      const id = win.id;
      const record = () => { if (!globalThis.__testWindowShown.has(id)) globalThis.__testWindowShown.set(id, Date.now()); };
      win.once('show', record);
      if (win.isVisible()) record();
    });` : '';
  fs.writeFileSync(launcher, `const { app } = require('electron');\n${timingProbe}\napp.setAsDefaultProtocolClient = () => false;\napp.setPath('home', ${JSON.stringify(home)});\napp.setPath('appData', ${JSON.stringify(appData)});\nrequire(${JSON.stringify(path.join(root, 'out/main/bootstrap.cjs'))});\n`);
  return openTestApp(dataDir, ports, undefined, {
    ...extraEnv, HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: appData,
    SHINEAI_SKIP_WORKTREE_CLEANUP: '1'
  }, [launcher, `--user-data-dir=${dataDir}`]);
}

export async function openTestApp(dataDir, ports = { auth: 19312, meeting: 18082 }, executablePath, extraEnv = {}, devArgs) {
  const env = { ...process.env, SHINEAI_DEV_BUTLER_DIR: path.join(dataDir, 'butler'), ...extraEnv, SHINEAI_DEV_USER_DATA_DIR: dataDir, SHINEAI_LOCAL_AUTH_PORT: String(ports.auth), SHINEAI_MEETING_GATEWAY_PORT: String(ports.meeting) };
  // Explicit legacy-install tests must also isolate the former development
  // edition's profile and ports; never fall through to the user's live data.
  if (executablePath) Object.assign(env, { SPECTRAI_DEV_USER_DATA_DIR: dataDir, SPECTRAI_LOCAL_AUTH_PORT: String(ports.auth), SPECTRAI_MEETING_GATEWAY_PORT: String(ports.meeting) });
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CHROME_CRASHPAD_PIPE_NAME;
  const devExecutable = process.env.SHINEAI_TEST_ELECTRON || path.join(root, '.runtime', 'electron',
    process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : process.platform === 'win32' ? 'electron.exe' : 'electron');
  const app = await _electron.launch({ executablePath: executablePath || devExecutable, args: executablePath ? [] : devArgs || [root], cwd: executablePath ? path.dirname(executablePath) : root, env, timeout: 120000 });
  try {
    // Keep animation frames available to screenshot/actionability checks while
    // Codex or another window covers the isolated test app on Windows.
    await app.evaluate(({app,webContents})=>{
      for(const contents of webContents.getAllWebContents())contents.setBackgroundThrottling(false);
      app.on('web-contents-created',(_event,contents)=>contents.setBackgroundThrottling(false));
    });
    const deadline = Date.now() + 120000;
    let page;
    while (Date.now() < deadline) {
      page = app.windows().find(p => !p.isClosed() && p.url().includes('/renderer/index.html'));
      if (page) break;
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    if (!page) throw new Error('Main renderer did not open');
    await page.waitForFunction(() => window.development?.getRuntimeInfo && (window.shineAI || window.spectrAI)?.session && document.querySelector('#root')?.children.length, undefined, { timeout: 120000 });
    // CI runners may use an English OS; only isolated test profiles opt into
    // the language expected by the existing Chinese UI regression selectors.
    if (env.SHINEAI_TEST_LANGUAGE) {
      if (!['zh-CN', 'en-US'].includes(env.SHINEAI_TEST_LANGUAGE)) throw Error('Unsupported test language');
      const reload = await page.evaluate(language => {
        if (localStorage.getItem('shineai-language') === language) return false;
        localStorage.setItem('shineai-language', language); return true;
      }, env.SHINEAI_TEST_LANGUAGE);
      if (reload) {
        await page.reload();
        await page.waitForFunction(() => window.shineAI?.session && document.querySelector('#root')?.children.length, undefined, { timeout: 120000 });
      }
    }
    return { app, page };
  } catch (error) { await app.close(); throw error; }
}
