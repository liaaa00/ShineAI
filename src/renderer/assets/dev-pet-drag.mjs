const KEY = 'shineai-pet-position-v1';
export function clampPetPosition(position, viewport, size = { width: 52, height: 52 }) {
  return {x: Math.max(8, Math.min(Number.isFinite(position?.x) ? position.x : viewport.width-size.width-16, Math.max(8,viewport.width-size.width-8))),y:Math.max(8,Math.min(Number.isFinite(position?.y) ? position.y : viewport.height-size.height-40,Math.max(8,viewport.height-size.height-32)))};
}
export function bindPetDrag(dock, host = window) {
  const trigger=dock.querySelector('[data-shine-reminder-trigger]');
  if(!trigger)return ()=>{};
  let position,gesture=null,suppressUntil=0,disposed=false;
  const size=()=>({width:trigger.offsetWidth||52,height:trigger.offsetHeight||52});
  const viewport=()=>({width:host.innerWidth,height:host.innerHeight});
  const save=()=>{try{host.localStorage.setItem(KEY,JSON.stringify(position));}catch{}};
  const panels=()=>{
    for(const panel of dock.querySelectorAll('.shine-reminder-panel,.shine-reminder-toast')){
      const width=panel.offsetWidth,height=panel.offsetHeight;
      const left=Math.max(8,Math.min(position.x+size().width-width,host.innerWidth-width-8));
      const proposed=position.y-height-8>=8?position.y-height-8:position.y+size().height+8;
      const top=Math.max(8,Math.min(proposed,host.innerHeight-height-32));
      Object.assign(panel.style,{position:'fixed',left:left+'px',top:top+'px',right:'auto',bottom:'auto',margin:'0'});
    }
  };
  const place=p=>{position=clampPetPosition(p,viewport(),size());Object.assign(dock.style,{left:position.x+'px',top:position.y+'px',right:'auto',bottom:'auto',insetInlineEnd:'auto',insetBlockEnd:'auto'});panels();};
  let initial;try{initial=JSON.parse(host.localStorage.getItem(KEY));}catch{}
  place(initial);
  const down=e=>{if(e.button!==0||e.isPrimary===false)return;suppressUntil=0;gesture={id:e.pointerId,x:e.clientX,y:e.clientY,start:{...position},moved:false};try{trigger.setPointerCapture(e.pointerId);}catch{}};
  const move=e=>{if(!gesture||e.pointerId!==gesture.id)return;const dx=e.clientX-gesture.x,dy=e.clientY-gesture.y;if(!gesture.moved&&Math.hypot(dx,dy)<5)return;gesture.moved=true;trigger.style.cursor='grabbing';e.preventDefault();place({x:gesture.start.x+dx,y:gesture.start.y+dy});};
  const end=(e,cancel=false)=>{if(!gesture||e.pointerId!==gesture.id)return;const g=gesture;gesture=null;if(g.moved){suppressUntil=Date.now()+600;if(cancel)place(g.start);else save();}trigger.style.cursor='grab';try{if(trigger.hasPointerCapture(e.pointerId))trigger.releasePointerCapture(e.pointerId);}catch{}};
  const up=e=>end(e),cancel=e=>end(e,true),lost=e=>{if(gesture)end(e,true);};
  const click=e=>{if(e.detail!==0&&Date.now()<suppressUntil){e.preventDefault();e.stopImmediatePropagation();suppressUntil=0;}};
  const resize=()=>{if(disposed)return;place(position);save();};
  trigger.style.touchAction='none';trigger.style.cursor='grab';
  trigger.addEventListener('pointerdown',down);trigger.addEventListener('pointermove',move);trigger.addEventListener('pointerup',up);trigger.addEventListener('pointercancel',cancel);trigger.addEventListener('lostpointercapture',lost);trigger.addEventListener('click',click,true);host.addEventListener('resize',resize);
  const mutations=new host.MutationObserver(panels);mutations.observe(dock,{childList:true,subtree:true});
  return ()=>{disposed=true;mutations.disconnect();host.removeEventListener('resize',resize);for(const [type,fn]of [['pointerdown',down],['pointermove',move],['pointerup',up],['pointercancel',cancel],['lostpointercapture',lost]])trigger.removeEventListener(type,fn);trigger.removeEventListener('click',click,true);if(gesture){try{trigger.releasePointerCapture(gesture.id);}catch{}}gesture=null;};
}
export function createPetDragRef(React) {
  const cleanup=React.useRef(null);
  React.useEffect(()=>()=>cleanup.current?.(),[]);
  return React.useCallback(node=>{cleanup.current?.();cleanup.current=node?bindPetDrag(node):null;},[]);
}
