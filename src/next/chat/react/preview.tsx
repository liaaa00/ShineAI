// ChatV2 预览入口（React）：真组件、真样式、真图标、真契约。
//
// 两条数据路径，同一套下游：
//   实机（Electron 里，preload 注入了 session API）→ bindings/client.mjs 读 get-history / conversation-history
//   离线（浏览器里跑 vite 产物）→ preview/fixtures 里同形状的夹具
// 两条都经过 bindings/projection.mjs 投影成轮次 IR / 项目分组，所以这一页验证的就是真链路那两层转换。
import { createRoot } from 'react-dom/client';
import { useEffect, useMemo, useState } from 'react';
import '../vendor/dsh/theme/design-platform.css';
import '../vendor/dsh/theme/base.css';
import './preview.css';
import { ChatFlow } from './ChatFlow.tsx';
import { IconSprite } from './IconSprite.tsx';
import { ApprovalPanel } from './ApprovalPanel.tsx';
import { Sidebar } from './Sidebar.tsx';
import { toTurns, groupByProject } from '../bindings/projection.mjs';
import { hasSessionApi, resolveSessionApi, loadSessionList, loadConversation } from '../bindings/client.mjs';
import { SESSION_MESSAGES, PERSISTED_SESSIONS, WORKSPACE } from '../preview/fixtures/session-messages.mjs';

const COLLAPSED_BY_DEFAULT = new Set(['d:\\AI\\docs']);

function App() {
  const params = new URLSearchParams(location.search);
  const [mode, setMode] = useState(params.get('mode') === 'full' ? 'full' : 'steps');
  const [running, setRunning] = useState(true);
  // live: 真机数据；fixture: 离线夹具。由宿主有没有 preload 注入决定，不靠开关。
  const [source, setSource] = useState(hasSessionApi() ? 'live' : 'fixture');
  const [sessions, setSessions] = useState(PERSISTED_SESSIONS);
  const [messages, setMessages] = useState(SESSION_MESSAGES);
  const [selectedId, setSelectedId] = useState(null);
  const [loadError, setLoadError] = useState(null);

  // 实机：先拿会话列表，再拿当前会话的消息。任何一步为空都退回夹具可见状态，绝不白屏。
  useEffect(() => {
    if (source !== 'live') return;
    const api = resolveSessionApi();
    let cancelled = false;
    (async () => {
      const list = await loadSessionList(api, { limit: 200, onError: (error) => setLoadError(String(error)) });
      if (cancelled) return;
      if (!list.length) { setSource('fixture'); return; }
      setSessions(list);
      const first = list.find((session) => session.status === 'running') ?? list[0];
      setSelectedId(first.id);
      const history = await loadConversation(api, first.id, { onError: (error) => setLoadError(String(error)) });
      if (cancelled) return;
      if (!history.length) { setSource('fixture'); return; }
      setMessages(history);
    })();
    return () => { cancelled = true; };
  }, [source]);

  const openSession = async (sessionId) => {
    setSelectedId(sessionId);
    if (source !== 'live') return;
    const history = await loadConversation(resolveSessionApi(), sessionId, { onError: (error) => setLoadError(String(error)) });
    setMessages(history);
  };

  const turns = useMemo(() => toTurns(messages, { running }), [messages, running]);

  const activeDir = useMemo(() => {
    const current = sessions.find((session) => session.id === selectedId);
    return current?.config?.workingDirectory ?? WORKSPACE;
  }, [sessions, selectedId]);

  const projects = useMemo(
    () =>
      groupByProject(sessions, { activeWorkingDirectory: activeDir }).map((project) => ({
        ...project,
        collapsed: COLLAPSED_BY_DEFAULT.has(project.id),
        sessions: project.sessions.map((session) => ({
          ...session,
          selected: session.id === selectedId || (!selectedId && project.active && session === project.sessions[0]),
          time: shortTime(session.time),
        })),
      })),
    [sessions, activeDir, selectedId],
  );

  return (
    <div className="shell">
      <IconSprite />
      <Sidebar projects={projects} onSelect={openSession} />
      <div className="shell-main">
        <div className="preview-bar">
          <b>会话流 ChatV2</b>
          <button type="button" aria-pressed={mode === 'steps'} onClick={() => setMode('steps')}>工作步骤</button>
          <button type="button" aria-pressed={mode === 'full'} onClick={() => setMode('full')}>完全展开</button>
          <label>
            <input type="checkbox" checked={running} onChange={(event) => setRunning(event.target.checked)} />
            最后一轮在跑
          </label>
          <span className="preview-source" title={loadError ?? ''}>
            {source === 'live' ? '实机数据' : '离线夹具'}
          </span>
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
