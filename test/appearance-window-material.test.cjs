const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {registerWindowMaterial}=require('../src/main/extensions/appearance-window-material.cjs');
test('native caption strip follows wallpaper and restores the latest theme without losing symbol colors',async()=>{
  const app=new EventEmitter(),window=new EventEmitter(),calls=[];let enabled=false;
  Object.assign(window,{getBackgroundColor:()=> '#ffffff',isDestroyed:()=>false,setTitleBarOverlay:options=>calls.push(options)});
  const refresh=registerWindowMaterial({app,BrowserWindow:{getAllWindows:()=>[window]},isEnabled:()=>enabled,ready:Promise.resolve()});
  await Promise.resolve();enabled=true;refresh();assert.equal(calls.at(-1).color,'#00000000');
  window.setTitleBarOverlay({color:'#101827',symbolColor:'#eeeeee',height:36});assert.equal(calls.at(-1).color,'#00000000');assert.equal(calls.at(-1).symbolColor,'#eeeeee');
  enabled=false;refresh();assert.deepEqual(calls.at(-1),{color:'#101827',symbolColor:'#eeeeee',height:36});
});
test('initial native caption strip defaults to transparent 40px overlay and preserves light symbols on dark splash windows',async()=>{
  const app=new EventEmitter(),mainWin=new EventEmitter(),splashWin=new EventEmitter();
  const mainCalls=[],splashCalls=[];
  Object.assign(mainWin,{getBackgroundColor:()=>'#ffffff',isDestroyed:()=>false,setTitleBarOverlay:options=>mainCalls.push(options)});
  Object.assign(splashWin,{getBackgroundColor:()=>'#000000',isDestroyed:()=>false,setTitleBarOverlay:options=>splashCalls.push(options)});
  registerWindowMaterial({app,BrowserWindow:{getAllWindows:()=>[mainWin,splashWin]},isEnabled:()=>false,ready:Promise.resolve()});
  await Promise.resolve();
  assert.deepEqual(mainCalls.at(-1),{color:'#00000000',symbolColor:'#1f2328',height:40});
  assert.deepEqual(splashCalls.at(-1),{color:'#00000000',symbolColor:'#eeeeee',height:36});
});
