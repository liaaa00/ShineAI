import assert from 'node:assert/strict';

export async function routeDetails({page,route,pair,report,aliases}) {
  if(route==='experts'){
    const card=page.locator('article[aria-label]').first();await card.waitFor();
    await pair('expert-card',null,.65,card);
    await card.getByRole('button',{name:/更多/}).click();
    const menu=page.locator('div.fixed[class*="z-"]').filter({has:page.getByText('编辑',{exact:true})}).last();await menu.waitFor();
    await pair('expert-context-menu',null,.65,menu);await page.mouse.click(100,100);
    await card.getByRole('button',{name:/查看专家/}).click();await page.waitForTimeout(400);
    await pair('expert-detail',null,.65);report.checks.expertCardMenuAndDetail=true;
  }
  if(route==='workflow'){
    // Workflow builder was intentionally retired by retired-features.cjs. Keep the
    // route in the wallpaper matrix, but verify that the retired editor is not
    // exposed instead of trying to interact with its removed "空白创建" entry.
    await page.waitForTimeout(300);
    assert.equal(await page.getByRole('button',{name:'空白创建',exact:true}).count(),0);
    assert.equal(await page.locator('.react-flow').count(),0);
    assert.equal(await page.getByText('应用渲染异常',{exact:true}).count(),0);
    report.workflowEditorButtons=await page.getByRole('button').allTextContents();
    report.checks.workflowRetiredSurfaceHidden=true;
  }
}

export async function settingsDetails({page,pair,report}) {
  const nav=async(tab)=>{await page.evaluate(tab=>window.dispatchEvent(new CustomEvent('open-settings-tab',{detail:tab})),tab);await page.waitForTimeout(500);};
  await nav('skills');await page.getByRole('button',{name:'📥 导入',exact:true}).click();
  const menu=page.locator('div.absolute[class*="z-50"]').filter({has:page.getByRole('button',{name:/从 URL \/ GitHub 导入/})});await menu.waitFor();
  await pair('skill-import-menu',null,.65,menu);
  await menu.getByRole('button',{name:/从 URL \/ GitHub 导入/}).click();
  const dialog=page.locator('div.fixed.inset-0').filter({has:page.locator('input[placeholder*="GitHub"]')}).last();await dialog.waitFor();
  await pair('skill-import-dialog',null,.65,dialog);
  const input=dialog.locator('input').first();await input.fill('https://example.invalid/fixture.md');await pair('skill-import-input',null,.65,input);
  await dialog.getByRole('button',{name:'取消',exact:true}).click();
  await page.getByRole('button',{name:/技能市场/}).click();await page.waitForTimeout(1000);await pair('skill-market',null,.65);
  await nav('mcp');await pair('mcp-settings',null,.65);report.mcpButtons=await page.getByRole('button').allTextContents();
  await nav('providers');await pair('provider-settings',null,.65);report.providerButtons=await page.getByRole('button').allTextContents();
  assert.equal(await page.getByText('应用渲染异常',{exact:true}).count(),0);
  report.checks.skillMarketImportPopupInputMcpAndProviders=true;
}
