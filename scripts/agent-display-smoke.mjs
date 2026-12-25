import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { root, openIsolatedDevApp, completeOnboarding } from './electron-test-helper.mjs';

const dir = fs.mkdtempSync(path.join(process.argv[2] || os.tmpdir(), 'agent-display-'));
const workspace = path.join(dir, 'workspace');
fs.mkdirSync(workspace);
const marker = 'LONG_ANALYSIS_FIXTURE';
const errors = [];
let app, page, active, rounds = 0;
const product = path.join(workspace,'index.html');
const modelName = 'deepseek-v4-1-flash-1214-26';
const content = '<!doctype html><h1>静态样例</h1><script>document.querySelector("h1").textContent="已打开网页样例"</script>';
const steps = ['确定页面布局','生成海景插画','编写单文件网页','验证页面并交付'];
function updatePlan(res,done) {
  const input = {steps:steps.map((step,i)=>({step,status:i<done?'completed':i===done?'in_progress':'pending'}))};
  chunk(res,{tool_calls:[{ index:0,id:`display-plan-${done}`,type:'function',function:{name:'update_plan',arguments:JSON.stringify(input)}}]});
  end(res,'tool_calls');
}
function chunk(res, delta, finish_reason = null) {
  res.write(`data: ${JSON.stringify({ id: 'display-fixture', object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }] })}\n\n`);
}
function end(res, reason) {
  chunk(res, {}, reason);
  res.end('data: [DONE]\n\n');
}
const server = http.createServer(async (req, res) => {
  try {
    let raw = '';
    for await (const part of req) raw += part;
    if (!JSON.parse(raw).stream) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: '展示专项' }, finish_reason: 'stop' }] }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (++rounds === 1) {
      active = res;
      chunk(res, { reasoning_content: `${marker} 示例内容\n`.repeat(160) });
    } else if (rounds === 2) {
      active = res;
      chunk(res,{content:'正在编写网页。'});
    } else {
      chunk(res, { content: '**展示回归完成**，文件已生成：index.html' });
      end(res, 'stop');
    }
  } catch (e) { errors.push(e.message); res.destroy(); }
});
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  ({ app, page } = await openIsolatedDevApp(path.join(dir, 'profile'), { auth: 19859, meeting: 18659 }, { SHINEAI_TEST_LANGUAGE: 'zh-CN' }));
  page.setDefaultTimeout(18000);
  page.on('pageerror', e => errors.push(e.message));
  await completeOnboarding(page);
  const src = fs.readFileSync(path.join(root, 'out/renderer/assets/index-0LVJEr5c.js'), 'utf8');
  const aliases = ['useSessionStore', 'useUIStore'].map(k => src.match(new RegExp(`${k} as (\\w+)`))[1]);
  const id = await page.evaluate(async ({ workspace, base, aliases, modelName }) => {
    const api = window.shineAI;
    await api.settings.update('backgroundAiAnalysisEnabled', false);
    const p = await api.provider.create({ id: 'agent-display', name: '展示专项', adapterType: 'openai-api', command: 'api', enabled: true, apiBaseUrl: base, apiKey: 'fixture-only', defaultModel: modelName, availableModels: [modelName,'vendor/' + 'extended-model-name-'.repeat(4)] });
    const session = await api.session.create({ name: '展示专项', providerId: p.provider?.id || p.data?.id || p.id, workingDirectory: workspace, model: modelName, worktreeEnabled: false });
    if (!session.success) throw Error(session.error || 'fixture failed');
    const bundle = await import('./assets/index-0LVJEr5c.js');
    await bundle[aliases[0]].getState().fetchSessions();
    bundle[aliases[1]].getState().setActiveWorkspace('project');
    bundle[aliases[1]].setState({ newSessionEntryActive: false });
    return session.sessionId || session.id;
  }, { workspace, aliases, modelName, base: `http://127.0.0.1:${server.address().port}/v1` });
  await page.locator(`[data-tour="session-list"] [data-session-id="${id}"]`).first().click();
  const trigger=page.locator('[data-shine-model-menu]:visible').last();
  await trigger.filter({hasText:modelName}).click();
  const menu=page.locator('[data-shine-composer-popover="model"]');
  const modelSection=menu.locator('[data-shine-model-option-section="model"]');
  const effort=menu.locator('[data-shine-model-option-section="reasoning"]');
  await effort.locator('summary').click();
  await effort.getByRole('button',{name:'High',exact:true}).click();
  await effort.locator('summary').getByText('High',{exact:true}).waitFor();
  const measureMenu=async width=>menu.evaluate((el,width)=>{
    if(width) el.style.maxWidth=width+'px'; else el.style.removeProperty('max-width');
    const rect=el.getBoundingClientRect();
    const label=el.querySelector('summary > span');
    const value=label.nextElementSibling.firstElementChild;
    const buttons=[...el.querySelectorAll('[data-shine-model-option-section="reasoning"] button')];
    const visible=[...buttons,...el.querySelectorAll('summary,summary svg,[data-shine-collaboration] > span,[data-shine-model-option-section="reasoning"] summary span')];
    const fits=node=>{const r=node.getBoundingClientRect();return r.width>0 && r.left>=rect.left-1 && r.right<=rect.right+1;};
    return {width:el.offsetWidth,overflow:el.scrollWidth-el.clientWidth,labelRows:Math.round(label.offsetHeight/parseFloat(getComputedStyle(label).lineHeight)),
      visible:visible.every(fits),options:buttons.map(b=>b.textContent),modelFits:value.scrollWidth<=value.clientWidth+1,
      effortFits:buttons.every(b=>b.scrollWidth<=b.clientWidth+1),onScreen:rect.left>=0 && rect.right<=innerWidth};
  },width);
  const regular=await measureMenu(0);
  await modelSection.locator('summary').click();
  const compact=await measureMenu(256);
  console.log('模型弹窗',JSON.stringify({regular,compact}));
  for(const layout of [regular,compact]) {
    assert.ok(layout.overflow<=1 && layout.labelRows===1 && layout.visible && layout.effortFits && layout.onScreen,JSON.stringify(layout));
    assert.deepEqual(layout.options,['默认','Low','Med','High','XHigh']);
  }
  assert.ok(regular.modelFits);
  assert.ok(await modelSection.locator('button').evaluateAll(rows=>rows.some(row=>row.textContent.includes('extended-model-name')) && rows.every(row=>row.scrollWidth<=row.clientWidth+1)));
  await modelSection.locator('summary').click();
  await trigger.click();
  await menu.waitFor({state:'hidden'});
  await page.locator('[data-shine-composer] [data-shine-composer-editor]:visible').first().fill('测试智能体进度');
  await page.locator('[data-shine-composer] [data-composer-send]:visible').first().click();
  const live = page.locator('.wb-thinking-block:has(.wb-thinking-live):visible').last();
  const button = live.locator('button');
  await button.waitFor();
  assert.equal(await button.getAttribute('aria-expanded'), 'false');
  assert.equal((await button.innerText()).trim(), '分析详情');
  assert.equal(await page.locator('.wb-thinking-body').count(), 0);
  const footer = page.locator('[data-live-phase="thinking"] .wb-live-action:visible').first();
  await footer.waitFor();
  assert.equal(await footer.innerText(), '正在分析任务');
  const collapsed = (await live.boundingBox()).height;
  assert.ok(collapsed < 50);
  await button.click();
  const detail = live.locator('.wb-thinking-body');
  await detail.getByText(new RegExp(marker)).or(detail.filter({ hasText: marker })).first().waitFor();
  const size = await detail.evaluate(el => ({ height: el.clientHeight, total: el.scrollHeight, limit: Math.min(192, innerHeight * .28) }));
  assert.ok(size.height <= size.limit + 1 && size.total > size.height, JSON.stringify(size));
  await button.click();
  chunk(active, { reasoning_content: '追加分析示例' });
  await page.waitForTimeout(350);
  assert.equal(await page.locator('.wb-thinking-body').count(), 0);
  await page.evaluate(async ({aliases,id})=>{
    const store=(await import('./assets/index-0LVJEr5c.js'))[aliases[0]];
    const records=['ToolSearch','mcp__shineai-agent__search_skills','PowerShell'].flatMap((toolName,i)=>{
      const common={sessionId:id,toolUseId:'lookup-'+i,timestamp:new Date().toISOString(),content:''};
      return [{...common,role:'tool_use',id:'use-'+i,toolName,toolInput:JSON.stringify(i===2?{command:'Get-Date -Format "yyyyMMdd-HHmm"'}:{query:'skills'})},
        {...common,role:'tool_result',id:'result-'+i,toolResult:'[]',content:'[]',isError:false}];
    });
    store.setState(s=>({conversations:{...s.conversations,[id]:[...s.conversations[id],...records]}}));
  },{aliases,id});
  const details=page.locator('[data-shine-tool-flow]').filter({has:page.locator('[data-tool-use-id="lookup-0"]')}).first();
  const lookups=page.locator('[data-tool-use-id^="lookup-"] .wb-tool-row');
  await lookups.nth(2).waitFor();
  assert.equal(await details.locator(':scope > button').count(),0);
  assert.deepEqual(await lookups.locator('.wb-tool-row-label').allTextContents(),['查找可用工具 · skills','查找可用技能 · skills','获取当前时间']);
  assert.equal(await page.locator('.sa-plan,[data-testid="agent-progress"]').count(),0);
  assert.doesNotMatch(await page.locator('[data-shine-transcript]').first().innerText(),/已完成\s*\d+\s*步/);
  assert.doesNotMatch((await lookups.allTextContents()).join(' '),/ToolSearch|Get-Date|\[|执行完成/);
  await lookups.nth(2).click();
  assert.match(await page.locator('[data-tool-use-id="lookup-2"] [data-shine-tool-detail]').innerText(),/Get-Date/);
  await lookups.nth(2).click();
  console.log('无计划回放：逐行显示操作，命令详情按需展开');
  updatePlan(active,2);
  const plan = page.getByTestId('agent-plan');
  await plan.getByText('2/4',{exact:true}).waitFor();
  assert.equal(await plan.locator('li[data-state=done]').count(),2);
  assert.equal(await plan.locator('li[aria-current=step]').innerText(),steps[2]);
  await plan.locator('button').click();
  assert.equal(await plan.locator('li').count(),0);
  await plan.locator('button').click();
  await page.locator('[data-shine-transcript]').getByText('正在编写网页。',{exact:false}).first().waitFor();
  assert.equal(rounds,2);
  // Add a burst of tool receipts without any new task plan.
  await page.evaluate(async ({aliases,id})=>{
    const store=(await import('./assets/index-0LVJEr5c.js'))[aliases[0]];
    const records=Array.from({length:6},(_,i)=>{
      const common={sessionId:id,toolUseId:`read-fixture-${i}`,timestamp:new Date().toISOString(),content:''};
      return [{...common,role:'tool_use',id:`read-use-${i}`,toolName:'Read',toolInput:{file_path:`part-${i}.txt`}},
        {...common,role:'tool_result',id:`read-result-${i}`,toolResult:'ok',content:'ok',isError:false}];
    }).flat();
    store.setState(s=>({conversations:{...s.conversations,[id]:[...s.conversations[id],...records]}}));
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
  },{aliases,id});
  assert.equal(await page.locator('.sa-plan').count(),1);
  assert.deepEqual(await plan.locator('li').allTextContents(),steps);
  assert.equal(await plan.locator('.sa-plan-count').innerText(),'2/4');
  console.log('插入 6 次工具调用后，整项任务仍为 2/4');
  updatePlan(active,4);
  await page.locator('[data-shine-transcript] strong').filter({ hasText: '展示回归完成' }).first().waitFor();
  await page.locator('[data-testid="live-process-tip"]:visible').first().waitFor({ state: 'hidden' });
  const summary = page.locator('.sa-summary');
  await summary.filter({hasText:'4/4'}).waitFor();
  assert.equal(await summary.getAttribute('aria-expanded'),'true');
  await plan.getByText('4/4',{exact:true}).waitFor();
  const completedSteps = page.locator('[data-shine-tool-steps] .wb-tool-row');
  const completedCount = await completedSteps.count();
  assert.ok(completedCount>=2);
  await summary.click();
  assert.equal(await summary.getAttribute('aria-expanded'),'false');
  assert.equal(await plan.count(),0);
  assert.equal(await completedSteps.count(),0);
  assert.ok(await page.locator('[data-shine-transcript] strong').filter({hasText:'展示回归完成'}).first().isVisible());
  await summary.click();
  assert.equal(await completedSteps.count(),completedCount);
  await plan.getByText('4/4',{exact:true}).waitFor();
  await summary.click();
  console.log('工具记录和计划在结束后保留，手动折叠不隐藏最终回复', {completedCount});
  // Model adapters send file changes separately; inject only that record into this isolated session.
  fs.writeFileSync(product,content);
  await page.evaluate(async ({aliases,id,product})=>{
    const sessionStore=(await import('./assets/index-0LVJEr5c.js'))[aliases[0]];
    sessionStore.setState(s=>{
      const data=[...s.conversations[id]];
      const last=data.findLastIndex(m=>m.role==='assistant' && m.content?.includes('展示回归完成'));
      if(last<0) throw Error('missing final message');
      data.splice(last,0,{id:'product-fixture',sessionId:id,role:'assistant',content:'',timestamp:data[last].timestamp,fileChange:{filePath:product,changeType:'create',additions:1,deletions:0}});
      return {conversations:{...s.conversations,[id]:data}};
    });
  },{aliases,id,product});
  const card=page.locator('.sa-product');
  await card.getByText('index.html',{exact:true}).waitFor();
  assert.equal(await card.locator('iframe,.sa-cover').count(),0);
  assert.equal(await page.locator('.sa-plan').count(),0);
  assert.doesNotMatch(await summary.innerText(),/个步骤|已完成\s*\d+\s*步/);
  await card.getByRole('button',{name:'打开文件位置'}).waitFor();
  await card.getByRole('button',{name:'打开预览'}).waitFor();
  const layout=await card.evaluate(el=>{
    const slot=el.parentElement;
    const width=el.clientWidth;
    slot.style.width='320px';
    const overflow=el.scrollWidth-el.clientWidth;
    const narrowHeight=el.offsetHeight;
    const html=document.documentElement, before=html.className;
    html.classList.add('theme-light');
    const light=getComputedStyle(el).backgroundColor;
    html.classList.remove('theme-light');
    const dark=getComputedStyle(el).backgroundColor;
    html.className=before;
    slot.style.width='';
    return {width,overflow,light,dark,narrowHeight,height:el.offsetHeight};
  });
  assert.ok(layout.overflow<=1,JSON.stringify(layout));
  assert.notEqual(layout.light,layout.dark);
  assert.ok(layout.width<=520 && layout.height<80 && layout.narrowHeight<80,JSON.stringify(layout));
  assert.equal(await page.locator('.wb-thinking-body').count(), 0);
  assert.equal(await page.locator('[data-shine-transcript]').filter({hasText: marker}).count(), 0);
  const previewVisible = async () => (await Promise.all(app.windows().flatMap(win=>win.frames()).map(f=>f.locator('h1').filter({hasText:'已打开网页样例'}).first().isVisible().catch(()=>false)))).some(Boolean);
  assert.equal(await previewVisible(),false);
  await card.getByRole('button',{name:'打开预览'}).click();
  const deadline=Date.now()+10000;
  while (!(await previewVisible()) && Date.now()<deadline) await page.waitForTimeout(100);
  if (!await previewVisible()) {
    const frames = await Promise.all(app.windows().flatMap(win=>win.frames()).map(f=>f.evaluate(()=>({protocol: location.protocol, title:document.title, heading:document.querySelector('h1')?.innerText, size:[innerWidth, innerHeight], iframes:Array.from(document.querySelectorAll('iframe'),el=>[el.title, el.clientWidth, el.clientHeight]), previewError:document.querySelector('.sa-product [role=alert]')?.innerText})).catch(()=>({detached:true}))));
    console.error('预览窗口检查',JSON.stringify(frames));
    throw Error('HTML 预览未显示样例中的标题');
  }
  assert.equal(await card.locator('[role=alert]').count(),0);
  console.log('预览后窗口',app.windows().map(p=>p.url().split('/').pop()?.split('?')[0]));
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ collapsed, ...size, toolAndMarkdown: true, plan:'2/4 -> 4/4', summary:await summary.innerText(), layout, rounds, errors }));
} catch (error) {
  if (page && !page.isClosed()) console.error(await page.evaluate(() => ({ sample:document.querySelector('[data-shine-transcript]')?.innerText.slice(-450), phases: [...document.querySelectorAll('[data-live-phase]')].map(e => e.dataset.livePhase), blocks: document.querySelectorAll('.wb-thinking-block').length, tools: document.querySelectorAll('.wb-tool-group').length, final: document.body.innerText.includes('展示回归完成') })), { rounds, errors });
  throw error;
} finally {
  if (active && !active.writableEnded) active.destroy();
  server.closeAllConnections();
  server.close();
  await app?.close();
}
