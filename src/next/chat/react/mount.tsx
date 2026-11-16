// ChatV2 挂载入口：把新会话界面挂到真实 renderer 上，替代旧会话页。
//
// 三条设计约束（对应「选 B：直接替换，但保留回退」）：
//   1. 不改旧 bundle 一行代码：新界面是独立产物（chatv2-mount.js），以覆盖层形式挂在 body 上，
//      `html[data-chatv2="on"]` 时用 CSS 藏住旧 #root。所以「退回旧界面」= 去掉这个属性 + 卸载自己。
//   2. 一切数据读取都走 bindings/client.mjs（只读），没有 preload 时退回同形状夹具，
//      右上角如实标「离线夹具」，绝不假装是真数据。
//   3. 开关默认关闭（收缩决策）：只有 localStorage.chatV2='on' 或 ?chatV2=1 才挂载；
//      「退回旧界面」把它写回 'off'。
import { createRoot } from 'react-dom/client';
import { useEffect, useMemo, useState } from 'react';
import '../vendor/dsh/theme/design-platform.css';
import '../vendor/dsh/theme/base.css';
import './preview.css';
import './mount.css';
import { ChatFlow } from './ChatFlow.tsx';
import { TeamBoard } from './TeamBoard.tsx';
import { IconSprite } from './IconSprite.tsx';
import { Sidebar } from './Sidebar.tsx';
import { toTurns, groupByProject } from '../bindings/projection.mjs';
import {
  hasSessionApi, resolveSessionApi, loadSessionList, loadConversation,
  hasTeamApi, resolveTeamApi, loadTeamInstances, loadTeamTasks, loadTeamIdleStates,
} from '../bindings/client.mjs';
import { SESSION_MESSAGES, PERSISTED_SESSIONS, WORKSPACE } from '../preview/fixtures/session-messages.mjs';
import { TEAM_INSTANCES, TEAM_TASKS, TEAM_IDLE_STATES } from '../preview/fixtures/team-board.mjs';

const FLAG_KEY = 'chatV2';

// C 决策（2026-11-15）：整页替换默认关闭，保留代码与手动开启通道。
//   ?chatV2=1 或 localStorage.chatV2='on' → 挂载覆盖层
//   其余一律不挂，界面保持现有 ShineAI 会话页
function readFlag() {
  const params = new URLSearchParams(location.search);
  const fromUrl = params.get('chatV2');
  if (fromUrl === '1') return true;
  if (fromUrl === '0') return false;
  try {
    return localStorage.getItem(FLAG_KEY) === 'on';
  } catch {
    return false;
  }
}

function App({ onExit }) {
  const [mode, setMode] = useState('steps');
  const [source, setSource] = useState(hasSessionApi() ? 'live' : 'fixture');
  const [sessions, setSessions] = useState(PERSISTED_SESSIONS);
  const [messages, setMessages] = useState(SESSION_MESSAGES);
  const [selectedId, setSelectedId] = useState(null);
  const [note, setNote] = useState(null);
  // 视图：会话流 / 团队任务板。任务板与会话读的是两套通道，失败互不影响。
  const [view, setView] = useState('chat');
  const [teamInstances, setTeamInstances] = useState(TEAM_INSTANCES);
  const [teamTasks, setTeamTasks] = useState(TEAM_TASKS);
  const [teamMembers, setTeamMembers] = useState(TEAM_IDLE_STATES);
  const [teamSource, setTeamSource] = useState(hasTeamApi() ? 'live' : 'fixture');
  const [teamSelected, setTeamSelected] = useState(null);
  const [teamNote, setTeamNote] = useState(null);

  useEffect(() => {
    if (source !== 'live') return;
    const api = resolveSessionApi();
    let cancelled = false;
    (async () => {
      const list = await loadSessionList(api, { limit: 200, onError: (error) => setNote(String(error)) });
      if (cancelled) return;
      if (!list.length) { setSource('fixture'); return; }
      setSessions(list);
      const first = list.find((session) => session.status === 'running') ?? list[0];
      setSelectedId(first.id);
      const history = await loadConversation(api, first.id, { onError: (error) => setNote(String(error)) });
      if (cancelled) return;
      if (!history.length) { setSource('fixture'); return; }
      setMessages(history);
    })();
    return () => { cancelled = true; };
  }, [source]);

  // 团队任务板：进入视图时读实例，选中实例时读任务与成员。
  useEffect(() => {
    if (view !== 'team' || teamSource !== 'live') return;
    const api = resolveTeamApi();
    let cancelled = false;
    const onError = (error) => setTeamNote(String(error));
    (async () => {
      const instances = await loadTeamInstances(api, { onError });
      if (cancelled) return;
      if (!instances.length) { setTeamSource('fixture'); return; }
      setTeamInstances(instances);
      const first = instances[0];
      setTeamSelected(first.id);
      const [tasks, idle] = await Promise.all([
        loadTeamTasks(api, first.id, { onError }),
        loadTeamIdleStates(api, first.id, { onError }),
      ]);
      if (cancelled) return;
      setTeamTasks(tasks);
      setTeamMembers(idle);
    })();
    return () => { cancelled = true; };
  }, [view, teamSource]);

  const openTeam = async (instanceId) => {
    setTeamSelected(instanceId);
    if (teamSource !== 'live') return;
    const api = resolveTeamApi();
    const onError = (error) => setTeamNote(String(error));
    const [tasks, idle] = await Promise.all([
      loadTeamTasks(api, instanceId, { onError }),
      loadTeamIdleStates(api, instanceId, { onError }),
    ]);
    setTeamTasks(tasks);
    setTeamMembers(idle);
  };

  const openSession = async (sessionId) => {
    setSelectedId(sessionId);
    if (source !== 'live') return;
    setMessages(await loadConversation(resolveSessionApi(), sessionId, { onError: (error) => setNote(String(error)) }));
  };

  const running = sessions.find((session) => session.id === selectedId)?.status === 'running';
  const turns = useMemo(() => toTurns(messages, { running }), [messages, running]);
  const activeDir = useMemo(() => {
    const current = sessions.find((session) => session.id === selectedId);
    return current?.config?.workingDirectory ?? WORKSPACE;
  }, [sessions, selectedId]);
  const projects = useMemo(
    () =>
      groupByProject(sessions, { activeWorkingDirectory: activeDir }).map((project) => ({
        ...project,
        sessions: project.sessions.map((session) => ({
          ...session,
          selected: session.id === selectedId,
          time: shortTime(session.time),
        })),
      })),
    [sessions, activeDir, selectedId],
  );

  return (
    <div className="shell chatv2-shell">
      <IconSprite />
      <Sidebar projects={projects} onSelect={openSession} />
      <div className="shell-main">
        <div className="preview-bar">
          <b>ChatV2</b>
          <button type="button" aria-pressed={view === 'chat'} onClick={() => setView('chat')}>会话</button>
          <button type="button" aria-pressed={view === 'team'} onClick={() => setView('team')}>团队</button>
          {view === 'chat' ? (
            <>
              <button type="button" aria-pressed={mode === 'steps'} onClick={() => setMode('steps')}>工作步骤</button>
              <button type="button" aria-pressed={mode === 'full'} onClick={() => setMode('full')}>完全展开</button>
            </>
          ) : null}
          <span className="preview-source" title={(view === 'team' ? teamNote : note) ?? ''}>
            {(view === 'team' ? teamSource : source) === 'live' ? '实机数据' : '离线夹具'}
          </span>
          <button type="button" className="chatv2-exit" onClick={onExit}>退回旧界面</button>
        </div>
        {view === 'team' ? (
          <TeamBoard
            instances={teamInstances}
            selectedId={teamSelected ?? undefined}
            tasks={teamTasks}
            members={teamMembers}
            source={teamSource}
            note={teamNote}
            onSelect={openTeam}
          />
        ) : (
          <div className="stream">
            <ChatFlow turns={turns} mode={mode} />
          </div>
        )}
      </div>
    </div>
  );
}

/** 侧栏时间列：ISO → 今天的时分 / 昨天 / 月-日。 */
function shortTime(value) {
  if (!value) return undefined;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return undefined;
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }
  if (date.toDateString() === new Date(now.getTime() - 86_400_000).toDateString()) return '昨天';
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

function mount() {
  if (!readFlag()) return;
  if (document.getElementById('chatv2-mount')) return;
  const host = document.createElement('div');
  host.id = 'chatv2-mount';
  document.body.appendChild(host);
  document.documentElement.setAttribute('data-chatv2', 'on');
  const root = createRoot(host);
  const exit = () => {
    try { localStorage.setItem(FLAG_KEY, 'off'); } catch { /* 隐私模式下忽略 */ }
    document.documentElement.removeAttribute('data-chatv2');
    root.unmount();
    host.remove();
  };
  root.render(<App onExit={exit} />);
}

mount();
