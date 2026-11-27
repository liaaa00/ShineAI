// Keep the message the user is reading at the same viewport position while the
// conversation grows. React calls getSnapshotBeforeUpdate before replacing the
// message DOM and componentDidUpdate after the new layout has been measured.
function characterTop(node, offset) {
  const range = document.createRange();
  range.setStart(node, offset);
  range.setEnd(node, Math.min(offset + 1, node.data.length));
  return range.getClientRects()[0]?.top;
}

function distance(run, offset) {
  return Math.max(0, run.index - offset, offset - run.index - run.text.length + 1);
}

function textSamples(body, viewport) {
  const box = viewport.getBoundingClientRect();
  const bounds = body.getBoundingClientRect();
  const x = Math.max(bounds.left, box.left) + 8;
  for (const fraction of [.35, .45, .25, .55, .15, .7]) {
    const y = box.top + box.height * fraction;
    const caret = document.caretRangeFromPoint?.(x, y);
    const node = caret?.startContainer;
    if (node?.nodeType !== Node.TEXT_NODE || !body.contains(node)) continue;
    const offset = caret.startOffset;
    const start = Math.max(0, offset - 96);
    const runs = [...node.data.slice(start, offset + 96).matchAll(/[^\n\r*`~_|\[\]<>]+/g)]
      .map(match => ({ text: match[0], index: start + match.index }))
      .filter(run => run.text.trim().length >= 3)
      .sort((a, b) => distance(a, offset) - distance(b, offset));
    const samples = [];
    for (const { text, index } of runs) {
      const char = Math.min(text.length - 1, Math.max(0, offset - index));
      const top = characterTop(node, index + char);
      if (top != null && top >= box.top && top < box.bottom) samples.push({ text, char, top: top - box.top });
    }
    if (samples.length) return samples;
  }
  return [];
}

function uniqueCharacter(root, sample) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let found;
  for (let node; (node = walker.nextNode());) {
    const i = node.data.indexOf(sample.text);
    if (i < 0) continue;
    if (found || node.data.indexOf(sample.text, i + 1) >= 0) return null;
    found = { node, offset: Math.min(i + sample.char, node.data.length - 1) };
  }
  return found;
}

function visibleMessage(viewport) {
  const box = viewport.getBoundingClientRect();
  const rows = [...viewport.querySelectorAll('[data-message-id]')];
  return rows
    .map(row => ({ row, rect: row.getBoundingClientRect() }))
    .filter(({ rect }) => rect.bottom > box.top + 6 && rect.top < box.bottom - 6)
    .sort((a, b) => a.rect.top - b.rect.top)[0];
}

function snapshot(viewport) {
  const visible = visibleMessage(viewport);
  if (!visible) return null;
  const box = viewport.getBoundingClientRect();
  const body = visible.row.querySelector('.wb-stream-body, .markdown-renderer__body, .markdown-body');
  return {
    id: visible.row.dataset.messageId,
    top: visible.rect.top - box.top,
    samples: body ? textSamples(body, viewport) : []
  };
}

export function createReadingViewport(React) {
  return class ReadingViewport extends React.Component {
    constructor(props) {
      super(props);
      this.repairFrame = null;
      this.repairFrame2 = null;
    }

    componentWillUnmount() {
      if (this.repairFrame != null) cancelAnimationFrame(this.repairFrame);
      if (this.repairFrame2 != null) cancelAnimationFrame(this.repairFrame2);
    }

    getSnapshotBeforeUpdate(prev) {
      const { sessionId, live, viewportRef, follow } = this.props;
      if (prev.sessionId !== sessionId || !prev.live || follow.current) return null;
      const viewport = viewportRef.current;
      return viewport ? snapshot(viewport) : null;
    }

    repair(anchor) {
      const { viewportRef, follow } = this.props;
      const viewport = viewportRef.current;
      if (!viewport || follow.current) return;
      const row = [...viewport.querySelectorAll('[data-message-id]')]
        .find(item => item.dataset.messageId === anchor.id);
      if (!row) return;
      const box = viewport.getBoundingClientRect();
      const nextTop = row.getBoundingClientRect().top - box.top;
      const delta = nextTop - anchor.top;
      if (Math.abs(delta) > 0.25) viewport.scrollTop += delta;

      // If the anchored row's Markdown layout changed, use a unique text run as
      // a second pass. This runs after parent layout/effect scroll work as well.
      if (!anchor.samples.length) return;
      const body = row.querySelector('.markdown-renderer__body, .markdown-body, .wb-stream-body');
      if (!body) return;
      for (const sample of anchor.samples) {
        const hit = uniqueCharacter(body, sample);
        if (!hit) continue;
        const top = characterTop(hit.node, hit.offset);
        if (top == null) continue;
        viewport.scrollTop += top - viewport.getBoundingClientRect().top - sample.top;
        break;
      }
    }

    componentDidUpdate(prev, state, anchor) {
      if (!anchor) return;
      if (this.repairFrame != null) cancelAnimationFrame(this.repairFrame);
      if (this.repairFrame2 != null) cancelAnimationFrame(this.repairFrame2);
      this.repair(anchor);
      this.repairFrame = requestAnimationFrame(() => {
        this.repairFrame = null;
        this.repair(anchor);
        this.repairFrame2 = requestAnimationFrame(() => {
          this.repairFrame2 = null;
          this.repair(anchor);
        });
      });
    }

    render() {
      const { className, children } = this.props;
      return React.createElement('div', { className }, children);
    }
  };
}
