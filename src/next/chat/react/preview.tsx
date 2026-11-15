// ChatV2 预览入口（React）：真组件、真样式、真图标。
// 数据不再是手写 IR —— 而是「真实 IPC 返回形状」的消息数组，经 bindings/projection.mjs
// 投影成会话流 IR（turn / step / item），侧栏则由 session:get-history 形状的会话列表分组得到。
// 这样这一页验证的就是真链路里那两层转换，而不是另画一份假数据。
import { createRoot } from 'react-dom/client';
import { useMemo, useState } from 'react';
import '../vendor/dsh/theme/design-platform.css';
import '../vendor/dsh/theme/base.css';
import './preview.css';
import { ChatFlow } from './ChatFlow.tsx';
import { IconSprite } from './IconSprite.tsx';
import { ApprovalPanel } from './ApprovalPanel.tsx';
import { Sidebar } from './Sidebar.tsx';
import { toTurns, groupByProject } from '../bindings/projection.mjs';
import { SESSION_MESSAGES, PERSISTED_SESSIONS, WORKSPACE } from '../preview/fixtures/session-messages.mjs';

const COLLAPSED_BY_DEFAULT = new Set(['d:\\AI\\docs']);

function App() {
  const params = new URLSearchParams(location.search);
  const [mode, setMode] = useState(params.get('mode') === 'full' ? 'full' : 'steps');
  const [running, setRunning] = useState(true);

  // 与真链路同一套转换：conversation-history → 轮次 IR。
  const turns = useMemo(() => toTurns(SESSION_MESSAGES, { running }), [running]);
  // 与真链路同一套分组：get-history → 项目 → 会话。
  const projects = useMemo(
    () =>
      groupByProject(PERSISTED_SESSIONS, { activeWorkingDirectory: WORKSPACE }).map((project) => ({
        ...project,
        collapsed: COLLAPSED_BY_DEFAULT.has(project.id),
        sessions: project.sessions.map((session, index) => ({ ...session, selected: project.active && index === 0, time: shortTime(session.time) })),
      })),
    [],
  );

  return (
    <div className="shell">
      <IconSprite />
      <Sidebar projects={projects} />
      <div className="shell-main">
        <div className="preview-bar">
          <b>会话流 ChatV2</b>
          <button type="button" aria-pressed={mode === 'steps'} onClick={() => setMode('steps')}>工作步骤</button>
          <button type="button" aria-pressed={mode === 'full'} onClick={() => setMode('full')}>完全展开</button>
          <label>
            <input type="checkbox" checked={running} onChange={(event) => setRunning(event.target.checked)} />
            最后一轮在跑
          </label>
        </div>
        <div className="stream">
          <ChatFlow turns={turns} mode={mode} />
          <ApprovalPanel
            request={{
              requestKey: 'appr-fixture-1',
              title: '运行命令 npm run build（会写入 dist/）',
              description: '这个命令会修改工作区文件，需要你确认后才能执行。',
              detail: 'npm run build',
              allowLabel: '允许一次',
              rejectLabel: '拒绝',
            }}
          />
        </div>
      </div>
    </div>
  );
}

/** 侧栏时间列：真实列表给的是 ISO 时间，这里按「今天只显示时分」的惯例压短。 */
function shortTime(value) {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  const yesterday = new Date(now.getTime() - 86_400_000);
  if (date.toDateString() === yesterday.toDateString()) return '昨天';
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

createRoot(document.getElementById('root')).render(<App />);
