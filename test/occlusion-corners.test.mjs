import test from 'node:test';
import assert from 'node:assert/strict';
import { occlusionClipPath } from '../src/renderer/assets/dev-occlusion.js';

// Geometry measured in the real dev app: #root is 1448x996 and the hover panel
// (14px corner radius) covers 551..871 x 217.2..637.2.
const panel = { left: 551, top: 217.2, right: 871, bottom: 637.2 };

test('occlusion clip: cutouts without a radius keep the previous rectangular path', () => {
  assert.equal(occlusionClipPath(1448, 996, [{ ...panel, radius: 0 }]),
    'path("M0 0H1448V217.2H0ZM0 637.2H1448V996H0ZM0 217.2H551V637.2H0ZM871 217.2H1448V637.2H871Z")');
});

test('occlusion clip: a rounded panel gets a cutout with the same corner radius', () => {
  const path = occlusionClipPath(1448, 996, [{ ...panel, radius: 14 }]);
  assert.ok(path.startsWith('path(evenodd, "M0 0H1448V996H0Z'), path);
  assert.equal(path.match(/A14 14 0 0 1 /g)?.length, 4, path);
  assert.ok(path.includes('M565 217.2H857'), path);
  // The four former notches are now outside the cutout, so the lower UI shows there again.
  assert.ok(path.includes('V231.2A14 14 0 0 1 565 217.2Z'), path);
});

test('occlusion clip: the radius never exceeds half of the cutout', () => {
  const path = occlusionClipPath(400, 400, [{ left: 10, top: 10, right: 30, bottom: 20, radius: 14 }]);
  assert.equal(path.match(/A5 5 0 0 1 /g)?.length, 4, path);
});

test('occlusion clip: overlapping cutouts fall back to rectangular subtraction', () => {
  const path = occlusionClipPath(500, 500, [
    { left: 100, top: 100, right: 300, bottom: 300, radius: 14 },
    { left: 200, top: 200, right: 400, bottom: 400, radius: 14 }]);
  assert.ok(path.startsWith('path("M'), path);
  assert.ok(!path.includes('evenodd') && !path.includes('A14'), path);
  assert.equal(occlusionClipPath(500, 500, [
    { left: 100, top: 100, right: 300, bottom: 300, radius: 14 },
    { left: 200, top: 200, right: 400, bottom: 400, radius: 0 }]), path);
});

test('occlusion clip: mixed 0-radius drawer and rounded popover keep rounded corners on popover', () => {
  const path = occlusionClipPath(1448, 996, [
    { left: 1000, top: 0, right: 1448, bottom: 996, radii: [0, 0, 0, 0] },
    { left: 50, top: 200, right: 278, bottom: 460, radii: [10, 10, 10, 10] },
  ]);
  assert.ok(path.startsWith('path(evenodd, "M0 0H1448V996H0Z'), path);
  assert.equal(path.match(/A10 10 0 0 1 /g)?.length, 4, path);
  assert.ok(path.includes('M1000 0H1448V996H1000V0Z'), path);
});

test('occlusion clip: asymmetric per-corner radii emit arcs only on rounded corners', () => {
  const path = occlusionClipPath(800, 600, [
    { left: 400, top: 100, right: 700, bottom: 500, radii: [12, 0, 0, 12] },
  ]);
  assert.ok(path.startsWith('path(evenodd, "M0 0H800V600H0Z'), path);
  assert.equal(path.match(/A12 12 0 0 1 /g)?.length, 2, path);
  assert.ok(path.includes('M412 100H700V500H412A12 12 0 0 1 400 488V112A12 12 0 0 1 412 100Z'), path);
});
