import test from 'node:test';import assert from 'node:assert/strict';
import {clampPetPosition} from '../src/renderer/assets/dev-pet-drag.mjs';
import {patchPetDrag} from '../scripts/patch-pet-drag.mjs';
test('pet positions remain visible when window shrinks or stored coordinates are invalid',()=>{
 assert.deepEqual(clampPetPosition({x:2000,y:2000},{width:1000,height:740}),{x:940,y:656});
 assert.deepEqual(clampPetPosition({x:-900,y:NaN},{width:1000,height:740}),{x:8,y:648});
 assert.deepEqual(clampPetPosition(null,{width:1000,height:740}),{x:932,y:648});
});
test('pet integration changes only existing float hooks and is idempotent',()=>{
 const base='function ButlerFloat() {return {className: "shine-reminder-dock fixed z-[9999]",};}';
 const patched=patchPetDrag(base);assert.equal(patchPetDrag(patched),patched);assert.match(patched,/ref: petDragRef/);assert.throws(()=>patchPetDrag('function Other() {}'),/anchor changed/);
});
