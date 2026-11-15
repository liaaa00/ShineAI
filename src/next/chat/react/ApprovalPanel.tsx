// 审批卡片：结构与交互契约照 dsh packages/client/ui-approval/src/client/ApprovalCard.tsx，
// 样式用搬来的 ApprovalPanel.module.css 原文，按钮/状态点用搬来的 primitives。
//
// 唯一改造：dsh 的卡片是 Slot 工厂组件（renderFactorySlot + FactoryComponentPropsOf），
// 这里换成普通 props，决策回调由调用方给。
//
// 保留的关键行为（这是审批最容易做错的地方，逐条照抄）：
//   1. 一次决策只发一次：waiting ref 挡住重复点击，发送失败才复位。
//   2. Enter = 允许 / Esc = 拒绝，但只在焦点确实落在卡片内、且焦点不在输入控件里时生效。
//   3. 焦点在 button / a / role=button 上时 Enter 交给那个控件，不抢。
//   4. 带修饰键（Ctrl/Meta/Alt/Shift）不响应。
//   5. 输入法组字期间（isComposing / keyCode 229）和组字刚结束的那一次按键都不响应，
//      否则中文用户打完字按 Enter 会误批准。
//   6. keydown 已 defaultPrevented 就退出。
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Button } from '../vendor/dsh/primitives/Button.tsx';
import { StateDot } from '../vendor/dsh/primitives/StateDot.tsx';
import css from '../vendor/dsh/approval/ApprovalPanel.module.css';

export type ApprovalDecision = 'allow' | 'reject';

export interface ApprovalRequest {
  readonly requestKey: string;
  readonly title: string;
  readonly description?: string;
  readonly detail?: string;
  readonly allowLabel?: string;
  readonly rejectLabel?: string;
  readonly waitingLabel?: string;
}

export function ApprovalPanel({ request, onAnswer }: {
  request: ApprovalRequest;
  onAnswer?: (decision: ApprovalDecision) => void;
}) {
  const [answered, setAnswered] = useState<ApprovalDecision | null>(null);
  const waiting = useRef(false);
  const active = useRef(true);
  const composing = useRef(false);
  const compositionEnded = useRef(false);

  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);

  const answer = (decision: ApprovalDecision): void => {
    if (waiting.current || answered !== null) return;
    waiting.current = true;
    setAnswered(decision);
    try {
      onAnswer?.(decision);
    } catch {
      if (!active.current) return;
      waiting.current = false;
      setAnswered(null);
    }
  };

  const keydown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const element = event.target as Element;
    if (event.defaultPrevented || !event.currentTarget.contains(document.activeElement)
      || element.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""]') !== null) return;
    if (event.key !== 'Enter' && event.key !== 'Escape') return;
    if (event.key === 'Enter' && element.closest('button, a[href], [role="button"]') !== null) return;
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- IME 229 覆盖不实现 isComposing 的引擎
    if (event.repeat || composing.current || compositionEnded.current || event.nativeEvent.isComposing || event.keyCode === 229) return;
    answer(event.key === 'Enter' ? 'allow' : 'reject');
  };

  return (
    <div
      className={css.root}
      data-approval-key={request.requestKey}
      aria-busy={answered !== null}
      onKeyDown={keydown}
      onKeyUpCapture={() => { compositionEnded.current = false; }}
      onCompositionStartCapture={() => { composing.current = true; }}
      onCompositionEndCapture={() => { composing.current = false; compositionEnded.current = true; }}
    >
      <div className={css.card}>
        <div className={css.strip}>
          <StateDot state={answered === null ? 'warning' : 'ongoing'} />
          {answered === null ? (request.waitingLabel ?? '等待你的确认') : answered === 'allow' ? '已允许' : '已拒绝'}
        </div>
        <div className={css.body} tabIndex={0} role="group" aria-label="审批详情">
          <div className={css.heading}>
            <div className={css.headline}>{request.title}</div>
          </div>
          {request.description !== undefined ? <p className={css.description}>{request.description}</p> : null}
          {request.detail !== undefined ? <div className={css.command}>{request.detail}</div> : null}
        </div>
        <div className={css.actionRow}>
          <Button variant="outline" className={css.reject} disabled={answered !== null} onClick={() => answer('reject')}>
            {request.rejectLabel ?? '拒绝'}
          </Button>
          <Button variant="primary" disabled={answered !== null} onClick={() => answer('allow')}>
            {request.allowLabel ?? '允许一次'}
          </Button>
        </div>
      </div>
    </div>
  );
}
