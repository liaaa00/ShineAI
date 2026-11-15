// ChatV2 预览入口（React）：真组件、真样式、真图标，数据用离线夹具。
import { createRoot } from 'react-dom/client';
import { useMemo, useState } from 'react';
import '../vendor/dsh/theme/design-platform.css';
import '../vendor/dsh/theme/base.css';
import './preview.css';
import { ChatFlow } from './ChatFlow.tsx';
import { IconSprite } from './IconSprite.tsx';
import { FIXTURE_TURNS, FIXTURE_WITH_UNKNOWN } from '../preview/fixture.mjs';

function App() {
  const params = new URLSearchParams(location.search);
  const [mode, setMode] = useState(params.get('mode') === 'full' ? 'full' : 'steps');
  const [withUnknown, setWithUnknown] = useState(false);
  const turns = useMemo(() => (withUnknown ? FIXTURE_WITH_UNKNOWN : FIXTURE_TURNS), [withUnknown]);
  return (
    <>
      <IconSprite />
      <div className="preview-bar">
        <b>会话流 ChatV2</b>
        <button type="button" aria-pressed={mode === 'steps'} onClick={() => setMode('steps')}>工作步骤</button>
        <button type="button" aria-pressed={mode === 'full'} onClick={() => setMode('full')}>完全展开</button>
        <label>
          <input type="checkbox" checked={withUnknown} onChange={(event) => setWithUnknown(event.target.checked)} />
          含未知节点
        </label>
      </div>
      <ChatFlow turns={turns} mode={mode} />
    </>
  );
}

createRoot(document.getElementById('root')).render(<App />);
