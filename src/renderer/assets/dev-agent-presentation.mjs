import { turnEndedWithError, formatTaskElapsed } from './dev-task-progress.mjs';

function inputOf(m) {
  const input = m.toolInput ?? m.input;
  if (typeof input !== 'string') return input || {};
  try { return JSON.parse(input) || {}; } catch { return {}; }
}
// Session todo updates use epoch milliseconds, while messages typically carry ISO dates.
function timeOf(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value !== 'string' || !value.trim()) return NaN;
  return /^\d+$/.test(value.trim()) ? Number(value) : Date.parse(value);
}
function mapPlanStatus(rawStatus) {
  const raw = String(rawStatus || '').toLowerCase().replace(/[-_\s]/g, '');
  if (/^(completed|done|finished)$/.test(raw)) return 'done';
  if (/^(inprogress|running|active|current|doing)$/.test(raw)) return 'active';
  if (/^(failed|error)$/.test(raw)) return 'failed';
  if (/^cancelled$|^canceled$/.test(raw)) return 'cancelled';
  if (/^(deleted|removed)$/.test(raw)) return 'deleted';
  return 'pending';
}
function planRows(input) {
  const rows = [input.steps, input.plan, input.plan?.steps, input.todos, input.items].find(Array.isArray);
  if (!rows) return null;
  const items = rows.flatMap(row => {
    const label = typeof row === 'string' ? row : [row?.content, row?.step, row?.subject, row?.text, row?.title, row?.description, row?.activeForm]
      .find(value => typeof value === 'string' && value.trim());
    if (!label?.trim()) return [];
    const state = mapPlanStatus(row.status);
    return state === 'deleted' ? [] : [{ label: label.trim(), state }];
  });
  return items.length || !rows.length ? items : null;
}
const baseToolName = m => String(m?.toolName || '').split('__').pop();
const isPlan = m => /^(update_plan|todo_?write|todo-write)$/i.test(baseToolName(m));
const isTaskCreate = m => /^task_?create$/i.test(baseToolName(m));
const isTaskUpdate = m => /^task_?update$/i.test(baseToolName(m));
const media = /\.(?:html?|png|jpe?g|webp|gif)$/i;
function addChange(files, path, deleted) {
  if (typeof path !== 'string' || !media.test(path) || /^(?:[a-z]+:|[/\\]{2})/i.test(path.replace(/^[a-z]:[\\/]/i, '')) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(path)) return;
  const key = path.replaceAll('\\','/');
  if (deleted) files.delete(key); else files.set(key,path);
}

// Work on the render window, not the whole session. A plan snapshot belongs only to its user turn.
// Only a history stub (no details in memory) starts closed. A tool receipt is
// already a visible step even if earlier pages of this turn still need loading.
export function turnInitiallyOpen(groups, summary) {
  return !(summary?.totalToolRows > 0) || groups.some(g => g.type === 'tool_group' || g.type === 'file_change');
}

export function agentTurns(groups, { live, status, waiting, summaries = {}, todos } = {}) {
  const byGroup = new Map();
  let last;
  for (let start=0; start<groups.length;) {
    const user = groups[start++].message;
    if (user?.role !== 'user') continue;
    let end = start;
    while (end < groups.length && groups[end].message?.role !== 'user') end++;
    const rows = groups.slice(start,end);
    start = end;
    const current = end === groups.length;
    const events = rows.flatMap(g => g.messages || [g.message]).filter(Boolean);
    const results = new Map(events.filter(m=>m.role==='tool_result' && m.toolUseId).map(m=>[m.toolUseId,m]));
    const files = new Map(), planOnly = new Set(), taskMap = new Map();
    let steps = [], anchor, planAt, answer, calls = 0, lastAction = -1, answerAt = -1, failedTool = false, nextTaskId = 1;
    for (const [i,g] of rows.entries()) {
      const msg = g.message;
      if (g.type === 'tool_group') {
        lastAction = i;
        const uses = g.messages.filter(m=>m.role==='tool_use');
        let plans = 0;
        for (const m of uses) {
          calls++;
          const result = results.get(m.toolUseId);
          if (result?.isError || m.isError) { failedTool = true; continue; }
          if (isPlan(m)) {
            const next = planRows(inputOf(m));
            if (next) {
              const at = timeOf(m.timestamp);
              if (!anchor || !(at < planAt)) {
                taskMap.clear();
                steps = next;
                planAt = at;
                anchor ??= g;
              }
              plans++;
            }
          } else if (isTaskCreate(m)) {
            const inp = inputOf(m);
            const label = [inp.subject, inp.title, inp.content, inp.description, inp.activeForm].find(v => typeof v === 'string' && v.trim());
            if (label) {
              const rawId = inp.taskId ?? inp.id;
              const id = rawId != null && String(rawId).trim() ? String(rawId).trim() : String(nextTaskId++);
              const numId = Number(id);
              if (Number.isInteger(numId) && numId >= nextTaskId) nextTaskId = numId + 1;
              const st = mapPlanStatus(inp.status || 'pending');
              taskMap.set(id, { label: label.trim(), state: st === 'deleted' ? 'pending' : st });
              steps = [...taskMap.values()];
              planAt = timeOf(m.timestamp);
              anchor ??= g;
              plans++;
            }
          } else if (isTaskUpdate(m)) {
            const inp = inputOf(m);
            const rawId = inp.taskId ?? inp.id;
            const id = rawId != null ? String(rawId).trim() : '';
            if (id) {
              const prev = taskMap.get(id);
              const st = inp.status != null ? mapPlanStatus(inp.status) : (prev?.state || 'pending');
              if (st === 'deleted') {
                taskMap.delete(id);
                steps = [...taskMap.values()];
                planAt = timeOf(m.timestamp);
                anchor ??= g;
                plans++;
              } else {
                const label = [inp.subject, inp.title, inp.content, inp.description].find(v => typeof v === 'string' && v.trim()) || prev?.label;
                if (label) {
                  taskMap.set(id, { label: label.trim(), state: st });
                  steps = [...taskMap.values()];
                  planAt = timeOf(m.timestamp);
                  anchor ??= g;
                  plans++;
                }
              }
            }
          } else if (result && /^(write|write_file|write_to_file|create_file|shineai_write_file)$/i.test(m.toolName?.split('__').pop())) {
            const input = inputOf(m);
            addChange(files,input.file_path || input.path || input.filePath,false);
          }
        }
        if (plans && plans === uses.length && !g.messages.some(m=>m.isError)) planOnly.add(g);
      }
      if (msg?.fileChange) {
        const c = msg.fileChange;
        addChange(files,c.filePath,/^(delete|deleted|removed)$/i.test(c.changeType));
      } else if (msg?.role === 'assistant' && !msg.isThinking && !msg.isDelta && String(msg.content || '').trim()) {
        answer = g; answerAt = i;
      }
    }
    const count = Math.max(calls, Number(summaries?.[user.id]?.totalToolRows) || 0);
    const running = current && (live || waiting);
    // A session has just one live snapshot. Never attach it to an earlier turn or let
    // stale session data replace a newer in-message plan (including an explicit clear).
    const startedAt = timeOf(user.timestamp);
    if (current && Array.isArray(todos?.items) && (!todos.sessionId || !user.sessionId || todos.sessionId === user.sessionId)
        && (!todos.turnId || todos.turnId === (user.turnId || user.id))) {
      const updatedAt = timeOf(todos.updatedAt);
      if (updatedAt >= startedAt && (!anchor || !Number.isFinite(planAt) || updatedAt >= planAt)) {
        steps = planRows(todos) ?? steps;
      }
    }
    if (!rows.length || (!count && !steps.length && !files.size)) continue;
    const failed = (current && ['error','failed'].includes(status)) || turnEndedWithError(events);
    const stopped = (current && ['stopped','terminated','interrupted','paused'].includes(status)) || events.some(m=>m.isInterrupted || m.role==='system' && /^(用户已停止|已停止生成|AI 思考已中断|\[Request interrupted by user)/i.test(m.content));
    const done = steps.filter(s=>s.state==='done').length;
    const state = running ? 'live' : stopped ? 'stopped' : failed || steps.some(s=>s.state==='failed') ? 'failed' : !answer || answerAt < lastAction || failedTool || done < steps.length ? 'ended' : 'done';
    const elapsed = timeOf(events.at(-1)?.timestamp) - startedAt;
    const paths = [...files.values()];
    // Only a file the final reply actually points at is a deliverable. Earlier build artifacts
    // (e.g. an index.html used to render frames) must not reappear as the outcome of a turn
    // that delivered something else.
    const answerText = String(answer?.message?.content || '');
    const referenced = answerText.trim()
      ? paths.filter(p => { const base = p.replaceAll('\\', '/').split('/').pop(); return !!base && answerText.includes(base); })
      : paths;
    const product = referenced.find(p=>/\.html?$/i.test(p)) || referenced.at(-1);
    // A tool receipt describes an action, never a milestone of the user's task.
    const turn = { id:user.id, first:rows[0], defaultOpen:turnInitiallyOpen(rows,summaries?.[user.id]), anchor:steps.length ? (anchor ?? rows[0]) : undefined, answer, state, steps, done, count, planOnly, product,
      elapsed: elapsed >= 0 && elapsed < 86400000 ? elapsed / 1000 : null };
    for (const g of rows) byGroup.set(g,turn);
    if (current) last = turn;
  }
  return { byGroup, last };
}

// A passive thumbnail: no script, navigation, form submission or remote subresources.
export function staticDocument(source) {
  const template = document.createElement('template');
  template.innerHTML = source;
  template.content.querySelectorAll('script,meta,link,base,iframe,frame,object,embed,portal,template,noscript,video,audio,svg foreignObject').forEach(el=>el.remove());
  for (const el of template.content.querySelectorAll('*')) {
    if (el.namespaceURI !== 'http://www.w3.org/1999/xhtml' || !/^(?:style|div|section|article|aside|main|header|footer|nav|figure|figcaption|img|h[1-6]|p|span|b|i|strong|em|small|a|button|ul|ol|li|br|hr|pre|code|blockquote|table|thead|tbody|tr|th|td)$/i.test(el.localName)) { el.remove(); continue; }
    for (const attr of [...el.attributes]) {
      if (!['class','id','style','width','height','alt','viewbox','fill','stroke','d','x','y','r','cx','cy','points','transform'].includes(attr.name.toLowerCase()) &&
          !(el.localName === 'img' && attr.name === 'src' && /^data:image\/(?:png|jpeg|gif|webp);base64,/i.test(attr.value))) el.removeAttribute(attr.name);
    }
  }
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>body{margin:0;background:white}*{animation:none!important;transition:none!important}</style>${template.innerHTML}`;
}
const sizeOf = n => n >= 1048576 ? `${(n/1048576).toFixed(2)} MB` : n >= 1024 ? `${(n/1024).toFixed(1)} KB` : `${n} B`;
export function createAgentUI({ React, icons, openProduct, resolvePath, context }) {
  const h = React.createElement;
  const icon = (name,size=15) => h(icons[name],{size,strokeWidth:1.8,'aria-hidden':true});
  const caret = expanded => h('span',{className:'sa-caret','data-open':expanded},icon('ChevronRight',14));
  function Plan({ turn, zh }) {
    const [open,set] = React.useState(true);
    const names = zh ? {done:'已完成',active:'进行中',pending:'待执行',failed:'失败',cancelled:'已取消'} : {done:'Done',active:'In progress',pending:'Pending',failed:'Failed',cancelled:'Cancelled'};
    if (!turn.steps.length) return null;
    return h('section',{className:'sa-plan','data-testid':'agent-plan'},
      h('button',{type:'button','aria-expanded':open,onClick:()=>set(!open)},icon('ListChecks',17),zh?'任务进度':'Task progress',
        h('span',{className:'sa-plan-count'},`${turn.done}/${turn.steps.length}`),caret(open)),
      open && h('ol',null,turn.steps.map(({label,state},i)=>{
        if (state==='active' && turn.state!=='live') state='pending';
        return h('li',{key:i,'data-state':state,'aria-current':state==='active'?'step':undefined},
          h('span',{className:'sa-mark',title:names[state],'aria-label':names[state]},state==='done'?icon('Check',14):state==='failed'?icon('CircleAlert'):state==='cancelled'?'–':null),label);
      })));
  }
  function Summary({turn,zh,expanded,toggle}) {
    const label = (zh?{done:'已完成',ended:'本轮已结束',failed:'执行失败',stopped:'已停止'}:{done:'Completed',ended:'Turn ended',failed:'Failed',stopped:'Stopped'})[turn.state];
    const meta = turn.steps.length ? `${zh?'计划':'Plan'} ${turn.done}/${turn.steps.length}` : !turn.defaultOpen && !expanded ? (zh?'加载执行记录':'Load actions') : expanded ? (zh?'收起过程':'Hide actions') : (zh?'展开过程':'Show actions');
    return h('button',{type:'button',className:'sa-summary','data-state':turn.state,'data-shine-turn-marker':true,'aria-expanded':expanded,onClick:toggle},
      h('span',{className:'sa-outcome'},icon(turn.state==='done'?'CircleCheck':turn.state==='failed'?'CircleAlert':'ListChecks',16),label),
      turn.elapsed!=null && h('span',null,`· ${zh?'用时 ':''}${formatTaskElapsed(turn.elapsed,zh)}`),
      h('span',{className:'sa-stats'},meta,caret(expanded)));
  }
  function Product({sessionId,path,zh}) {
    const root = React.useRef(null);
    const [file,set] = React.useState(null);
    const [error,warn] = React.useState(false);
    const html = /\.html?$/i.test(path);
    React.useEffect(()=>{
      let disposed = false;
      const observer = new IntersectionObserver(async entries=>{
        if (!entries.some(e=>e.isIntersecting)) return;
        observer.disconnect();
        try {
          const full = resolvePath(path,sessionId);
          if (!/^(?:[a-z]:[\\/]|\/(?!\/))/i.test(full)) return;
          const response = await window.shineAI.fileManager.readFile(full,{...context(sessionId),sessionId},!html);
          if (disposed || !response || response.kind==='error' || response.error) return;
          const text = response.content;
          const image = response.dataUrl || response.imageDataUrl || response.imageData || text;
          const bytes = response.size ?? response.fileSize ?? (html && typeof text==='string' ? new Blob([text]).size : null);

          const src = !html && typeof image==='string' && /^data:image\/(png|jpeg|gif|webp);base64,/i.test(image) ? image : null;
          set({full,src,bytes});
        } catch { /* File is no longer readable: leave the original file actions in details. */ }
      },{rootMargin:'120px'});
      observer.observe(root.current);
      return ()=>{ disposed=true;observer.disconnect(); };
    },[path,sessionId,html]);
    async function run(action) {
      try { const result = await openProduct({path:file.full,action}); warn(!result?.ok); } catch { warn(true); }
    }
    const name = path.split(/[\\/]/).pop();
    return h('div',{className:'sa-product-slot',ref:root},file && h('article',{className:html?'sa-product sa-web-file':'sa-product'},
      file.src && h('div',{className:'sa-cover','aria-hidden':true},h('img',{src:file.src,alt:''})),
      h('div',{className:'sa-file'},icon('FileCode',21),h('div',{className:'sa-filename'},h('strong',{title:file.full},html ? h('bdi',null,name) : name),h('small',null,[html?(zh?'HTML 文件':'HTML file'):(zh?'图片':'Image'), Number.isFinite(file.bytes) && sizeOf(file.bytes)].filter(Boolean).join(' · '))),
        h('div',{className:'sa-file-actions'},h('button',{type:'button',title:zh?'打开文件位置':'Show in folder','aria-label':zh?'打开文件位置':'Show in folder',onClick:()=>run('reveal')},icon('FolderOpen'),!html && (zh?'打开文件位置':'Show in folder')),h('button',{type:'button','aria-label':zh?'打开预览':'Preview',onClick:()=>run('preview')},zh?(html?'预览':'打开预览'):'Preview',html && icon('ChevronRight',13)))),
      error && h('small',{role:'alert'},zh?'无法打开，请检查文件是否仍在原位置':'Could not open the file.')));
  }
  return {Plan,Summary,Product};
}
