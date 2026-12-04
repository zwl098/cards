const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const source = fs.readFileSync('app.js', 'utf8');
function productionFunction(name) {
  const match = source.match(new RegExp('^function ' + name + '\\([^]*?^}', 'm'));
  assert.ok(match, `${name} exists`);
  return match[0];
}

// Reproduce a 60 Hz display with the arrival spin in progress. This regression
// used to submit only every third frame despite an otherwise smooth rAF clock.
const draws = [];
const clock = {
  screen: 'home', document: { hidden: false }, motion: { matches: false },
  pack3d: { spin: .5, face: 0, ok: true }, progress: 0, grip: null, motes: [],
  stage: { classList: { contains: () => false } }, requestAnimationFrame: () => 1,
  drawPack3d: now => draws.push(now), drawMouthLight: () => {},
};
vm.runInNewContext(productionFunction('packFrame') + ';globalThis.frame=packFrame;', clock);
for (let i = 1; i <= 60; i++) clock.frame(i * 1000 / 60);
assert.equal(draws.length, 60, 'Arrival spin submits every available frame');
draws.length = 0;
clock.pack3d.spin = 0;
for (let i = 61; i <= 120; i++) clock.frame(i * 1000 / 60);
assert.ok(draws.length >= 19 && draws.length <= 21, 'Settled pack retains its lower render budget');
draws.length = 0;
clock.pack3d.face = .5;
for (let i = 121; i <= 180; i++) clock.frame(i * 1000 / 60);
assert.equal(draws.length, 60, 'Returning from the tearing pose also stays smooth');
clock.document.hidden = true;
clock.frame(4000);
assert.equal(draws.length, 60, 'Hidden page does not draw');

let reads = 0, width = 500;
const sizing = { pack3d: { ok: true, canvas: {
  get clientWidth() { reads++; return width; }, get clientHeight() { reads++; return 700; },
} }, window: { devicePixelRatio: 1 } };
vm.runInNewContext(productionFunction('sizePack3d') + ';globalThis.size=sizePack3d;', sizing);
for (let i = 0; i < 60; i++) sizing.size();
assert.equal(reads, 2, 'Stable pack measures dimensions once, not on every frame');
sizing.window.devicePixelRatio = 2;
sizing.size();
assert.equal(sizing.pack3d.canvas.width, 1000, 'Display density changes refresh backing resolution');
width = 300; sizing.pack3d.sizeDirty = true;
sizing.size();
assert.equal(sizing.pack3d.canvas.width, 600, 'Resize invalidation refreshes backing resolution');
const classes = new Set();
const input = { mobileRender: false, motion: { matches: false }, screen: 'result',
  card: { classList: { contains: key => classes.has(key) } },
  ctaRow: { classList: { contains: () => classes.has('waiting') } },
  cardStage: { classList: { contains: () => classes.has('advancing') } } };
vm.runInNewContext(productionFunction('canTiltCard') + ';globalThis.canTilt=canTiltCard;', input);
assert.equal(input.canTilt(), true);
for (const state of ['hold', 'waiting', 'advancing']) {
  classes.add(state);
  assert.equal(input.canTilt(), false, `Pointer tilt cannot replace the ${state} animation`);
  classes.delete(state);
}
input.mobileRender = true;
assert.equal(input.canTilt(), false, 'Touch input retains its existing gesture path');
console.log('Render scheduling checks passed (arrival, settled sway, pose return, hidden page, resize, DPR and reveal input).');
