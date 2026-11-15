// ChatV2 预览入口（React）：真组件、真样式、真图标，数据用离线夹具。
import { createRoot } from 'react-dom/client';
import { useMemo, useState } from 'react';
import '../vendor/dsh/theme/design-platform.css';
import '../vendor/dsh/theme/base.css';
import './preview.css';
import { ChatFlow } from './ChatFlow.tsx';
import { IconSprite } from './IconSprite.tsx';
import { ApprovalPanel } from './ApprovalPanel.tsx';
import { Sidebar } from './Sidebar.tsx';
import { FIXTURE_TURNS, FIXTURE_WITH_UNKNOWN } from '../preview/fixture.mjs';

function App() {
  const params = new URLSearchParams(location.search);
  const [mode, setMode] = useState(params.get('mode') === 'full' ? 'full' : 'steps');
  const [withUnknown, setWithUnknown] = useState(false);
  const turns = useMemo(() => (withUnknown ? FIXTURE_WITH_UNKNOWN : FIXTURE_TURNS), [withUnknown]);
  const groups = [
    { label: '今天', sessions: [
      { id: 's1', title: '把 PRD 第 4 节的内部编号改成业务语言', time: '14:22', selected: true },
      { id: 's2', title: '导出脚本跑不通，排查权限', time: '11:05' },
      { id: 's3', title: '核对导出页数和书签目录', time: '09:41' },
    ] },
    { label: '昨天', sessions: [
      { id: 's4', title: '周报自动化脚本', time: '18:30' },
      { id: 's5', title: '把审批链路补上超时归 deny', time: '16:12' },
    ] },
  ];
  return (
    <div className="shell">
      <IconSprite />
      <Sidebar groups={groups} workspaceName="ShineAI" />
      <div className="shell-main">
      <div className="preview-bar">
        <b>会话流 ChatV2</b>
        <button type="button" aria-pressed={mode === 'steps'} onClick={() => setMode('steps')}>工作步骤</button>
        <button type="button" aria-pressed={mode === 'full'} onClick={() => setMode('full')}>完全展开</button>
        <label>
          <input type="checkbox" checked={withUnknown} onChange={(event) => setWithUnknown(event.target.checked)} />
          含未知节点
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

createRoot(document.getElementById('root')).render(<App />);
