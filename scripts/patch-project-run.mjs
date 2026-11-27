import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
function once(source, from, to, label) {
  if (source.includes(to)) return source;
  if (source.split(from).length !== 2) throw new Error('Project run anchor changed: ' + label);
  return source.replace(from, to);
}
// Adds a ▶ run button to every project frame header on the workbench canvas.
// The button is inert until the "projectRunEnabled" experimental setting is on,
// which the settings page will not toggle on its own.
export function patchProjectRunFiles() {
  const mainFile = path.join(root, 'src/main/index.js');
  let main = fs.readFileSync(mainFile, 'utf8');
  main = once(
    main,
    'require("./extensions/local-cli-status.cjs").register(a02);',
    'require("./extensions/local-cli-status.cjs").register(a02);require("./extensions/project-run.cjs").register(a02);',
    'register project run'
  );
  // The terminal bridge spawns its shell with no argument list. A run button has
  // to hand the command to the shell so it executes and reports a real exit code;
  // typing it into an interactive prompt leaves PowerShell waiting at ">>".
  main = once(
    main,
    'a0a=Ce["spawn"](a0d["path"],[],{',
    'a0a=Ce["spawn"](a0d["path"],require("./extensions/project-run.cjs").shellArgsForCommand(a02["command"],a0d["path"]),{',
    'pty spawn honours a run command'
  );
  fs.writeFileSync(mainFile, main);

  const preloadFile = path.join(root, 'src/preload/index.js');
  let preload = fs.readFileSync(preloadFile, 'utf8');
  if (!preload.includes('"projectRunBridge"')) {
    const anchor = '\nelectron.contextBridge.exposeInMainWorld("development", {';
    const api = `
electron.contextBridge.exposeInMainWorld("projectRunBridge", {
  list: dir => electron.ipcRenderer.invoke("project-run:list", dir),
  scan: payload => electron.ipcRenderer.invoke("project-run:scan", payload),
  save: payload => electron.ipcRenderer.invoke("project-run:save", payload),
  remove: payload => electron.ipcRenderer.invoke("project-run:remove", payload)
});`;
    if (!preload.includes(anchor)) throw new Error('Project run preload anchor changed');
    preload = preload.replace(anchor, api + anchor);
  }
  fs.writeFileSync(preloadFile, preload);

  // The workbench lives in its own chunk; the run button belongs to the canvas
  // group header, which is rendered there.
  const workbenchFile = path.join(root, 'src/renderer/assets/index-DKmSc9lP.js');
  let ui = fs.readFileSync(workbenchFile, 'utf8');
  // The group frame is a separate component from CanvasBoard, so the directory
  // resolver has to travel through the existing canvas actions context.
  ui = once(
    ui,
    '  openGroupHistory: noop,\n  newSessionInGroup: noop\n});',
    '  openGroupHistory: noop,\n  newSessionInGroup: noop,\n  projectDirOf: () => null\n});',
    'actions context default'
  );
  ui = once(
    ui,
    '      removeGroup: (id) => updateLayout((prev) => removeGroup(prev, id)),',
    `      removeGroup: (id) => updateLayout((prev) => removeGroup(prev, id)),
      // A project group's key is the normalised directory, which is not
      // necessarily a key in the context map, so resolve through ofPath and fall
      // back to the key itself when it is already an absolute path.
      projectDirOf: (group) => {
        const key = group?.projectKey?.trim();
        if (!key) return null;
        const context = projectContextRef.current?.(key);
        if (context?.workingDirectory?.trim()) return context.workingDirectory.trim();
        if (context?.workspaceId) {
          const workspace = latest.current.model.workspaces?.find?.((item) => item.id === context.workspaceId);
          if (workspace?.rootPath?.trim()) return workspace.rootPath.trim();
          return null;
        }
        return /^[a-z]:[\\\\/]|^\\/|^\\\\\\\\/.test(key) ? key : null;
      },`,
    'actions projectDirOf'
  );
  const importLine = 'import { createProjectRunUI } from "./dev-project-run.mjs";\n';
  if (!ui.includes(importLine)) ui = importLine + ui;
  ui = once(
    ui,
    'const GROUP_HEADER_H = 34;',
    `const projectRunUI = createProjectRunUI({ React: reactExports, ReactDOM: reactDomExports, jsxRuntimeExports, useSettingsStore, useUIStore, useShellTerminalStore, openDockPanel: () => useWorkbenchDockStore.getState().setPanel("terminal"), language: () => instance.language });
const GROUP_HEADER_H = 34;`,
    'create project run UI'
  );
  // Insert after the history button so the run control sits with the other
  // header actions rather than pushing the title around.
  const historyBlock = `      groupHistoryKey(group) && /* @__PURE__ */ jsxRuntimeExports.jsx(
        "button",
        {
          type: "button",
          className: "wb-group-btn wb-group-history nodrag",
          "aria-label": t2("canvas.group.history"),
          title: t2("canvas.group.history"),
          onClick: () => actions.openGroupHistory(group),
          children: /* @__PURE__ */ jsxRuntimeExports.jsx(History, { className: "h-3.5 w-3.5" })
        }
      ),`;
  const withRun = historyBlock + `
      group.kind === "project" && /* @__PURE__ */ jsxRuntimeExports.jsx(projectRunUI.RunButton, {
        dir: actions.projectDirOf(group),
        className: "nodrag"
      }),`;
  ui = once(ui, historyBlock, withRun, 'canvas group run button');
  fs.writeFileSync(workbenchFile, ui);

  // The experimental toggle lives with the other general toggles. Off by
  // default: nothing is scanned or run until the user opts in.
  const mainUiFile = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');
  let mainUi = fs.readFileSync(mainUiFile, 'utf8');
  // Extend the terminal tab factory with an optional run descriptor. Existing
  // callers pass two arguments and keep their current behaviour.
  mainUi = once(
    mainUi,
    '  createTab: async (shell2, cwd2) => {\n    const { tabs: tabs2, isCreatingTab } = get2();',
    '  createTab: async (shell2, cwd2, run2) => {\n    const { tabs: tabs2, isCreatingTab } = get2();',
    'createTab run signature'
  );
  mainUi = once(
    mainUi,
    `      const result2 = await getPtyBridge().create({
        shell: shell2,
        cwd: resolvedCwd
      });`,
    `      const result2 = await getPtyBridge().create({
        shell: shell2,
        cwd: resolvedCwd,
        ...run2?.command ? { command: run2.command } : {}
      });`,
    'createTab run command'
  );
  mainUi = once(
    mainUi,
    `      const { id: id2, shell: actualShell } = result2;
      const title2 = shellDisplayName(actualShell);`,
    `      const { id: id2, shell: actualShell } = result2;
      const title2 = run2?.title ? String(run2.title).slice(0, MAX_TITLE_LENGTH) : shellDisplayName(actualShell);`,
    'createTab run title'
  );
  mainUi = once(
    mainUi,
    `        activeTabId: id2,
        isCreatingTab: false
      }));
    } catch (err) {
      console.error("[ShellTerminal] 创建异常:", err);
      set2({ isCreatingTab: false });
    }
  },`,
    `        activeTabId: id2,
        isCreatingTab: false
      }));
      return id2;
    } catch (err) {
      console.error("[ShellTerminal] 创建异常:", err);
      set2({ isCreatingTab: false });
      return null;
    }
  },`,
    'createTab returns id'
  );
  mainUi = once(
    mainUi,
    '  quickReplyEnabled: false,\n  askUserQuestionEnabled: true,',
    '  quickReplyEnabled: false,\n  projectRunEnabled: false,\n  askUserQuestionEnabled: true,',
    'project run default setting'
  );
  const toggleAnchor = `      /* @__PURE__ */ jsxRuntimeExports.jsx(
        SettingRow,
        {
          title: t2("general.settings.quickReplyEnabled.title"),
          description: t2("general.settings.quickReplyEnabled.description"),`;
  const toggle = `      /* @__PURE__ */ jsxRuntimeExports.jsx(
        SettingRow,
        {
          title: instance.language.startsWith("zh") ? "项目运行（实验）" : "Project Run (Experimental)",
          description: instance.language.startsWith("zh")
            ? "开启后工作台的项目框头多一个 ▶：把编译 / 启动命令存成按钮（可扫描 package.json、.NET 项目和脚本），点一下在停靠终端里跑，失败了一键交给 AI 修。默认关闭。"
            : "Adds a ▶ to project frames on the workbench: save build / start commands as buttons (scans package.json, .NET projects and scripts), run them in the dock terminal with one click, and hand failures to the AI. Off by default.",
          children: /* @__PURE__ */ jsxRuntimeExports.jsx(
            SemanticSwitch,
            {
              checked: settings3.projectRunEnabled === true,
              onChange: (v2) => updateSetting("projectRunEnabled", v2),
              size: "sm",
              label: instance.language.startsWith("zh") ? "项目运行" : "Project Run"
            }
          )
        }
      ),
${toggleAnchor}`;
  mainUi = once(mainUi, toggleAnchor, toggle, 'project run setting row');
  fs.writeFileSync(mainUiFile, mainUi);
  return true;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) patchProjectRunFiles();
