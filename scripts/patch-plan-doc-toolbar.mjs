import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// 「Plan 文档」入口从右下角悬浮球搬进 composer 工具条。
//
// 现状（上游原生）：
//   (!!latestPlanDocumentInfo.path || !!session2?.config?.planModeEnabled) && (
//     <button className="fixed right-6 bottom-24 z-40 ... rounded-full">…</button>
//   )
//   fixed + bottom-24 是相对视口的硬编码坐标（距底 96px），本版 composer
//   比上游默认更高（多出一行模型/记忆/目录/权限选择），于是这个胶囊正好
//   骑在输入框右上沿，看着像长在输入框里，还压住输入框右上的图标按钮。
//
// 改法：删掉悬浮 button，在 ConversationSessionToolbar 的 chip 组里加一个
//   同排图标按钮，点击打开同一份 PlanPreviewDrawer。工具条自己持 state，
//   因为抽屉开关原来是 ConversationView 的局部 state，工具条取不到。
//   抽屉 open=false 时 `if (!open) return null`，挂在工具条里不占位。
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundleFile = path.join(root, 'src/renderer/assets/index-0LVJEr5c.js');

const once = (s, from, to, label) => {
  if (s.includes(to)) return s;
  if (s.split(from).length !== 2) throw new Error('Plan document anchor changed: ' + label);
  return s.replace(from, to);
};

// 悬浮按钮的起止标记。中间大段 JSX 不参与匹配，只切掉这一段。
const FIXED_HEAD =
  '(!!latestPlanDocumentInfo.path || !!session2?.config?.planModeEnabled) && /* @__PURE__ */ jsxRuntimeExports.jsxs(';
const FIXED_TAIL =
  '        /* @__PURE__ */ jsxRuntimeExports.jsx(\n          PlanPreviewDrawer,';

const STATE_ANCHOR = '  const showMemoryEntry = !!sessionId;';
const STATE_BLOCK = [
  '  const shinePlanDocPath = typeof currentSession?.config?.planDocumentPath === "string" ? currentSession.config.planDocumentPath : "";',
  '  const shinePlanDocUpdatedAt = typeof currentSession?.config?.planDocumentUpdatedAt === "string" ? currentSession.config.planDocumentUpdatedAt : "";',
  '  const shineShowPlanDoc = !!currentSession && (!!shinePlanDocPath || !!currentSession?.config?.planModeEnabled);',
  '  const [shinePlanDocOpen, setShinePlanDocOpen] = reactExports.useState(false);',
  '  reactExports.useEffect(() => {',
  '    setShinePlanDocOpen(false);',
  '  }, [sid]);',
  STATE_ANCHOR,
].join('\n');

const CHIP_ANCHOR = '    !draft && renderSessionModeChip(),';
const CHIP_BUTTON = [
  CHIP_ANCHOR,
  '    !draft && shineShowPlanDoc && /* @__PURE__ */ jsxRuntimeExports.jsx("div", { className: "relative flex-shrink-0", children: /* @__PURE__ */ jsxRuntimeExports.jsx(',
  '      "button",',
  '      {',
  '        type: "button",',
  '        "data-shine-plan-doc": "1",',
  '        disabled: !shinePlanDocPath,',
  '        onClick: () => setShinePlanDocOpen((open) => !open),',
  '        "aria-label": instance.t("conversationMessageBubble:planPreview.documentTitle"),',
  '        title: shinePlanDocPath || instance.t("conversationMessageBubble:planPreview.documentNotCreated"),',
  '        className: `${COMPOSER_CHIP_CLASS} ${shinePlanDocOpen ? "bg-accent-blue/15 text-accent-blue" : "text-text-muted hover:bg-bg-hover hover:text-text-secondary"} disabled:opacity-40 disabled:cursor-not-allowed`,',
  '        children: /* @__PURE__ */ jsxRuntimeExports.jsx(FileText, { size: 13, className: "flex-shrink-0" })',
  '      }',
  '    ) }),',
  '    !draft && shineShowPlanDoc && /* @__PURE__ */ jsxRuntimeExports.jsx(PlanPreviewDrawer, {',
  '      open: shinePlanDocOpen,',
  '      documentPath: shinePlanDocPath || void 0,',
  '      documentUpdatedAt: shinePlanDocUpdatedAt || void 0,',
  '      onClose: () => setShinePlanDocOpen(false)',
  '    }),',
].join('\n');

export function patchPlanDocToolbar(source) {
  let s = source;

  // 1) 摘掉右下角悬浮球，保留紧随其后的 PlanPreviewDrawer（无害，恒 open=false）。
  const start = s.indexOf(FIXED_HEAD);
  if (start >= 0) {
    const end = s.indexOf(FIXED_TAIL, start);
    if (end < 0) throw new Error('Plan document anchor changed: floating button tail');
    // 连行进缩进一起切掉，否则剩下的 PlanPreviewDrawer 会被推深一层。
    const lineStart = s.lastIndexOf('\n', start) + 1;
    s = s.slice(0, lineStart) + s.slice(end);
  }

  // 2) 工具条内新增状态。
  if (!s.includes('const shinePlanDocPath =')) {
    if (s.split(STATE_ANCHOR).length !== 2) throw new Error('Plan document anchor changed: toolbar state');
    s = s.replace(STATE_ANCHOR, STATE_BLOCK);
  }

  // 3) chip 组末尾加同排图标按钮，并挂上抽屉。
  if (!s.includes('"data-shine-plan-doc"')) {
    if (s.split(CHIP_ANCHOR).length !== 2) throw new Error('Plan document anchor changed: toolbar chips');
    s = s.replace(CHIP_ANCHOR, CHIP_BUTTON);
  }

  return s;
}

export function patchPlanDocToolbarFiles() {
  const before = fs.readFileSync(bundleFile, 'utf8');
  const after = patchPlanDocToolbar(before);
  if (after !== before) fs.writeFileSync(bundleFile, after);
  return after !== before;
}
