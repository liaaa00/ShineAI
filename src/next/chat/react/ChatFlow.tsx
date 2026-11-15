// ChatV2 会话流（React）—— 组件与样式来自 DeepSeek Harness 的真实实现，不是复刻。
//
// 搬运来源（/tmp/dsh-analysis @39163dd3）：
//   vendor/dsh/chat/TurnProcessNodeView.module.css   ← packages/client/ui-chat/src/client/chat/
//   vendor/dsh/chat/TurnTriggerNodeView.module.css   ← 同上
//   vendor/dsh/chat/ChatGroupSeat.module.css         ← 同上
//   vendor/dsh/chat/AssistantMarkdown.module.css     ← 同上
//   vendor/dsh/chat/ReasoningRow.module.css          ← 同上
//   vendor/dsh/primitives/icons/*                    ← packages/client/ui-primitives/src/icons/
//   vendor/dsh/theme/*                               ← packages/client/ui-theme/src/styles/
//
// 与 dsh 的差别只有一处：dsh 的节点组件读它自己的 ChatNode 契约（location/slots/stores），
// 这里改成读我们 core/nodes.mjs 产出的节点（同一套闭集）。组件本身的结构、class、交互原样。
import { useCallback, useMemo, useState } from 'react';
import {
  IconChevronDownOutlineRegular,
  IconSearchOutlineRegular,
  IconFolderOpenOutlineRegular,
  IconEditOutlineRegular,
  IconCodeOutlineRegular,
  IconChecklistOutlineRegular,
  IconPlanOutlineRegular,
  IconContextInjectionOutlineRegular,
} from '../vendor/dsh/primitives/icons/index.tsx';
import processCss from '../vendor/dsh/chat/TurnProcessNodeView.module.css';
import triggerCss from '../vendor/dsh/chat/TurnTriggerNodeView.module.css';
import groupCss from '../vendor/dsh/chat/ChatGroupSeat.module.css';
import markdownCss from '../vendor/dsh/chat/AssistantMarkdown.module.css';
import { MarkdownText } from '../vendor/dsh/primitives/markdown/MarkdownText.tsx';
import rowCss from './processRow.module.css';
import runningCss from './running.module.css';
import layoutCss from './layout.module.css';
import { buildTimeline, isCollapsed } from '../core/nodes.mjs';
// 工具文案复用已有的 metaFold 规则（同一套 WorkBuddy/dsh 口径），不复制一份
import { describeTool, summarizeToolSegment } from '../../../renderer/assets/dev-tool-summary.mjs';

const asOperation = (tool) => ({ toolName: tool.name, toolInput: tool.input, isError: tool.status === 'failed' });
const summaryOfGroup = (tools) => summarizeToolSegment(tools.map(asOperation));

/** dsh 的 formatRunDuration 口径：返回 [{text, numeric}]，数字段用等宽。 */
function formatRunDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return [];
  const parts = [];
  const push = (text, numeric) => parts.push({ text, numeric });
  if (ms < 1000) {
    push(`${Math.round(ms)}`, true);
    push('ms', false);
    return parts;
  }
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) {
    push(`${seconds}`, true);
    push('s', false);
    return parts;
  }
  push(`${Math.floor(seconds / 60)}`, true);
  push('m ', false);
  push(`${seconds % 60}`, true);
  push('s', false);
  return parts;
}

const ACTIVITY_ICON = {
  read: IconFolderOpenOutlineRegular,
  search: IconSearchOutlineRegular,
  edit: IconEditOutlineRegular,
  commands: IconCodeOutlineRegular,
  plan: IconPlanOutlineRegular,
  tools: IconChecklistOutlineRegular,
};

const activityOfGroup = (group) =>
  ({ read: 'read', search: 'search', modify: 'edit', command: 'commands', plan: 'plan', research: 'search', external: 'tools', collab: 'tools', diagnostics: 'tools', other: 'tools' }[group] ?? 'tools');

// ---------- TurnTriggerNodeView：用户消息卡 ----------
function TurnTriggerCard({ text, time }) {
  const [open, setOpen] = useState(false);
  const firstLine = String(text).split('\n')[0].trim();
  const title = firstLine.length > 60 ? `${firstLine.slice(0, 60)}…` : firstLine;
  return (
    <section className={triggerCss.root} data-turn-trigger="">
      <button className={triggerCss.header} type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={triggerCss.icon} aria-hidden>
          <IconContextInjectionOutlineRegular size={14} />
        </span>
        <span className={triggerCss.title}>{title}</span>
        {time ? <time className={triggerCss.time}>{time}</time> : null}
        <IconChevronDownOutlineRegular size={12} className={open ? triggerCss.openChevron : triggerCss.chevron} />
      </button>
      {open ? (
        <div className={triggerCss.body}>
          <div className={triggerCss.content}>{text}</div>
        </div>
      ) : null}
    </section>
  );
}

// ---------- TurnProcessNodeView：轮次过程行（内容上方） ----------
function TurnProcessRow({ turn, open, onToggle }) {
  const hasContent = turn.nodes.some((node) => node.kind !== 'user');
  const reason = turn.nodes.find((node) => node.kind === 'turnError')
    ? 'error'
    : turn.nodes.find((node) => node.kind === 'turnMaxTokens')
      ? 'maxTokens'
      : undefined;
  const stopped = turn.stopped === true;
  const elapsedMs = turn.startedAt === undefined || turn.endedAt === undefined
    ? undefined
    : Math.max(1000, turn.endedAt - turn.startedAt);
  const duration = elapsedMs === undefined || stopped || reason === 'error' ? undefined : formatRunDuration(elapsedMs);
  // dsh 四种文案：已停止 / 本轮失败 / 用时 X / 工作完成
  const label = stopped ? '已停止' : reason === 'error' ? '本轮失败' : duration === undefined ? '工作完成' : '用时';
  return (
    <button
      type="button"
      className={processCss.root}
      data-open={open || undefined}
      data-turn-process={turn.key}
      data-turn-process-messages={turn.nodes.length}
      data-turn-process-tool-calls={countTools(turn.nodes)}
      disabled={!hasContent}
      aria-expanded={hasContent ? open : undefined}
      onClick={(event) => {
        event.currentTarget.focus();
        onToggle();
      }}
    >
      <span className={processCss.label}>
        {label}
        {duration ? (
          <>
            {' '}
            {duration.map((part, index) => (
              <span key={index} className={part.numeric ? processCss.durationNumber : undefined}>{part.text}</span>
            ))}
          </>
        ) : null}
      </span>
      {hasContent ? <IconChevronDownOutlineRegular className={processCss.chevron} /> : null}
    </button>
  );
}

const countTools = (nodes) =>
  nodes.reduce((total, node) => total + (node.kind === 'tool' ? 1 : node.kind === 'processGroup' ? node.tools.length : 0), 0);

// ---------- 过程组：ChatGroupSeat ----------
function ProcessGroupSeat({ node, collapsed }) {
  const [open, setOpen] = useState(!collapsed);
  const segment = summaryOfGroup(node.tools);
  const ActivityIcon = ACTIVITY_ICON[activityOfGroup(segment.group)] ?? IconChecklistOutlineRegular;
  return (
    <div className={groupCss.root}>
      <button
        className={groupCss.title}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className={groupCss.leading}>
          <span className={groupCss.activityIcon}>
            <ActivityIcon size={14} />
          </span>
          <span className={groupCss.chevron}>
            <IconChevronDownOutlineRegular size={14} />
          </span>
        </span>
        <span className={groupCss.label}>{segment.text}</span>
      </button>
      {open ? (
        <div className={`${groupCss.body} ${groupCss.expandedBody}`}>
          <div className={groupCss.content}>
            {node.tools.map((tool, index) => (
              <ProcessRow key={`${tool.name}:${index}`} tool={tool} />
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

// ---------- 过程子行：ReasoningRow 的次级排版 ----------
function ProcessRow({ tool }) {
  const group = summarizeToolSegment([asOperation(tool)]).group;
  const LeadingIcon = ACTIVITY_ICON[activityOfGroup(group)] ?? IconChecklistOutlineRegular;
  const failed = tool.status === 'failed';
  const detail = failed && tool.result ? String(tool.result).split('\n')[0] : undefined;
  return (
    <div className={rowCss.row}>
      <div className={rowCss.head}>
        <span className={rowCss.leading}><LeadingIcon size={14} /></span>
        <span className={rowCss.title}>{describeTool(tool.name, tool.input)}</span>
      </div>
      {detail ? <div className={rowCss.detail}>{detail}</div> : null}
    </div>
  );
}

// ---------- 正文：AssistantMarkdown 外壳 + dsh 的 MarkdownText（真解析器） ----------
// MarkdownText 是 ui-primitives 的产物：GFM + KaTeX + 代码块 + 脚注，cordis-free，
// 只通过 props 拿本地化文案。这里给中文 labels，其余用它的默认行为。
const MARKDOWN_LABELS = {
  code: { copyLabel: '复制', copiedLabel: '已复制' },
  footnotes: '脚注',
};

function AssistantBody({ text, streaming }) {
  return (
    <div className={markdownCss.root}>
      <div className={markdownCss.body}>
        <MarkdownText text={String(text)} streaming={streaming === true} labels={MARKDOWN_LABELS} />
      </div>
    </div>
  );
}

// ---------- 进行中：ChatView .running ----------
function RunningStatus() {
  return (
    <div className={runningCss.running} data-chat-running="">
      <span className={runningCss.shimmer}>深度思考中</span>
    </div>
  );
}

function TurnBlock({ turn, mode }) {
  const [open, setOpen] = useState(mode === 'full');
  const userNode = turn.nodes.find((node) => node.kind === 'user');
  const content = turn.nodes.filter((node) => node.kind !== 'user');
  const expanded = turn.running || open;
  return (
    <>
      {userNode ? <TurnTriggerCard text={userNode.text} /> : null}
      {!turn.running ? <TurnProcessRow turn={turn} open={open} onToggle={() => setOpen(!open)} /> : null}
      {expanded
        ? content.map((node, index) => (
            <NodeView key={`${node.kind}:${index}`} node={node} mode={mode} running={turn.running} />
          ))
        : null}
    </>
  );
}

function NodeView({ node, mode, running }) {
  switch (node.kind) {
    case 'assistant':
      return <AssistantBody text={node.text} streaming={running} />;
    case 'processGroup':
      return <ProcessGroupSeat node={node} collapsed={isCollapsed(node, mode, running)} />;
    case 'tool':
      return <ProcessRow tool={node} />;
    case 'compaction':
      return <div className={rowCss.row}><div className={rowCss.head}><span className={rowCss.title}>上下文已压缩</span></div></div>;
    default:
      return null;
  }
}

/**
 * @param turns 轮次 IR 数组（core/nodes.mjs 的输入形状）
 * @param mode  'steps' | 'full'
 */
export function ChatFlow({ turns, mode = 'steps' }) {
  const timeline = useMemo(() => buildTimeline(turns), [turns]);
  const anyRunning = timeline.some((turn) => turn.running);
  return (
    <div className={layoutCss.column}>
      {timeline.map((turn) => (
        <TurnBlock key={turn.key} turn={turn} mode={mode} />
      ))}
      {anyRunning ? <RunningStatus /> : null}
    </div>
  );
}
