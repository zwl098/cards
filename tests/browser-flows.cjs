const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const STORE = '100bcards-local-home-v2';

// Build valid saved cards using the unchanged production engine. Only the test
// storage is seeded; browser code, timers, gestures and effects run unmodified.
function fixtures() {
  const source = fs.readFileSync('app.js', 'utf8');
  const noop = () => {};
  const sandbox = {
    crypto: require('node:crypto').webcrypto, console,
    setTimeout: noop, clearTimeout: noop, requestAnimationFrame: noop,
    cancelAnimationFrame: noop, addEventListener: noop,
    matchMedia: () => ({ matches: false, addEventListener: noop }),
    navigator: { userAgent: 'browser-fixtures', platform: 'test', maxTouchPoints: 0, languages: ['zh-CN'] },
    localStorage: { getItem: () => null, setItem: noop },
    document: { addEventListener: noop, hidden: false }, window: {},
    devicePixelRatio: 1, innerWidth: 1280, innerHeight: 720, performance: { now: () => 0 },
  };
  vm.runInNewContext(source.slice(0, source.lastIndexOf('/* ===================== presentation layer:')) + `
    const cards=[];
    for(const tier of [0,1,2,3,4,0,0,0,0,0]){
      const weights=[0,0,0,0,0];weights[tier]=1;
      let got;
      for(let i=0;i<100;i++){
        got=drawDramaticPack(save.drama,[],weights,new Set(),new Set(),null,true);
        if(got.person.tier===tier&&!cards.some(c=>c.key===personKey(got.person)))break;
      }
      if(got.person.tier!==tier)throw new Error('Could not generate fixture tier '+tier);
      cards.push({key:personKey(got.person),wishId:got.person.wishId,queue:got.queue,tier});
    }
    globalThis.fixture={fresh:save,cards};
  })();`, sandbox, { timeout: 20000 });
  return JSON.parse(JSON.stringify(sandbox.fixture));
}

async function saved(page) {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key)), STORE);
}
async function ready(page) {
  await page.locator('#resultView').waitFor({ state: 'visible' });
  await page.waitForFunction(() => !document.querySelector('#personCard').classList.contains('hold') &&
    !document.querySelector('.cta-row').classList.contains('waiting') &&
    !document.querySelector('#cardStage').classList.contains('advancing'));
}
async function tap(page, selector, mobile) {
  // The pouch continuously floats; waiting for a stable layout would never end.
  if (selector === '#pouch') {
    const box = await page.locator(selector).boundingBox();
    assert.ok(box);
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    if (mobile) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
    return;
  }
  if (mobile) await page.locator(selector).tap();
  else await page.locator(selector).click();
}
async function drag(page, selector, mobile, direction = 1, fraction = .72) {
  const box = await page.locator(selector).boundingBox();
  assert.ok(box, `${selector} has bounds`);
  const x = box.x + box.width * (direction > 0 ? .15 : .85);
  const y = box.y + box.height * .48;
  const end = Math.max(5, Math.min(page.viewportSize().width - 5, x + direction * box.width * fraction));
  if (mobile) {
    const session = await page.context().newCDPSession(page);
    try {
      const point = x => ({ x, y, id: 1, radiusX: 4, radiusY: 4, force: 1 });
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point(x)] });
      for (let n = 1; n <= 12; n++) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [point(x + (end - x) * n / 12)] });
        await page.waitForTimeout(17);
      }
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } finally { await session.detach(); }
  } else {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(end, y, { steps: 12 });
    await page.mouse.up();
  }
}

async function settledUpgrade(page, mobile, output, label) {
  await page.locator('#levelDialogOk').waitFor({ state: 'visible' });
  await page.waitForFunction(() => Number(document.querySelector('#levelNum').textContent.match(/\d+/)[0]) === JSON.parse(localStorage.getItem('100bcards-local-home-v2')).level.lv);
  await page.locator('#levelDialog').evaluate(async dialog => {
    await Promise.all(dialog.getAnimations({ subtree: true })
      .filter(animation => Number.isFinite(animation.effect.getComputedTiming().iterations))
      .map(animation => animation.finished.catch(() => {})));
  });
  assert.equal(await page.locator('#levelDialog .lu-row').count(), 5);
  assert.equal(await page.locator('#levelDialog .lu-row').last().evaluate(row => getComputedStyle(row).opacity), '1');
  const bounds = await page.locator('#levelDialogBody').boundingBox();
  assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= page.viewportSize().width + 1 && bounds.y + bounds.height <= page.viewportSize().height + 1, 'Upgrade panel fits viewport');
  await page.screenshot({ path: path.join(output, `${label}-upgrade-settled.png`) });
  await tap(page, '#levelDialogOk', mobile);
}

module.exports = async function runFlows(browser, origin, output, options = {}) {
  const fixture = fixtures();
  const results = [];
  const checkpoint = path.join(output, 'flow-results.json');
  const previous = fs.existsSync(checkpoint) ? JSON.parse(fs.readFileSync(checkpoint, 'utf8')) : [];
  for (const mobile of [false, true]) {
    const label = mobile ? 'mobile' : 'desktop';
    for (const scenario of options.scenarios ?? ['ten-pack', 'rarity-upgrade-chest', 'level-chest-reload']) {
      const testedAt = new Date().toISOString();
      const context = await browser.newContext({
        viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
        isMobile: mobile, hasTouch: mobile, reducedMotion: 'no-preference',
      });
      const seed = structuredClone(fixture.fresh);
      Object.assign(seed, { guideSeen: true, sound: false, packs: { 'base:10': 1, 'base:1': 2 }, currentPack: 'base:10' });
      if (scenario === 'rarity-upgrade-chest') {
        seed.level = { lv: 1, charge: 9, tints: Array(9).fill(0) };
        const [first, ...rest] = fixture.cards;
        seed.pending = { cards: [first.key], wishId: first.wishId, queue: first.queue, pack: 'base:10', rest };
      }
      if (scenario === 'level-chest-reload') {
        seed.packs = { 'base:1': 2 };
        seed.currentPack = 'base:1';
        seed.level = { lv: 1, charge: 9, tints: Array(9).fill(0) };
      }
      await context.addInitScript(({ key, seed }) => {
        if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(seed));
      }, { key: STORE, seed });
      await context.route('**/*', route => {
        const url = new URL(route.request().url());
        return url.origin === origin || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort();
      });
      const page = await context.newPage();
      const errors = [], warnings = [], checks = [], reveals = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => {
        if (message.type() === 'warning' && /interrupted|recover/i.test(message.text())) warnings.push(message.text());
      });
      page.setDefaultTimeout(30000);
      try {
        console.log(`Starting ${label} ${scenario}`);
        await page.goto(origin, { waitUntil: 'networkidle' });
        await page.evaluate(() => document.fonts.ready);
        await page.locator('#pouch').waitFor({ state: 'visible' });
        if (scenario === 'level-chest-reload') {
          await tap(page, '#pouch', mobile);
          await ready(page);
          await tap(page, '#againButton', mobile);
          await settledUpgrade(page, mobile, output, label);
          checks.push('single-pack level-up and fully rendered five-row odds panel');
          const before = await saved(page);
          assert.ok(before.chests > 0);
          await tap(page, '#levelChest', mobile);
          await page.waitForFunction(() => document.body.classList.contains('chest-collecting'));
          const committed = await saved(page);
          assert.equal(committed.chests, 0);
          const packCount = value => Object.values(value.packs).reduce((sum, n) => sum + n, 0);
          assert.equal(packCount(committed) - packCount(before), before.chests);
          await page.reload({ waitUntil: 'networkidle' });
          const restored = await saved(page);
          assert.deepEqual(restored.keys, committed.keys);
          assert.deepEqual(restored.packs, committed.packs);
          assert.deepEqual(restored.level, committed.level);
          assert.equal(restored.chests, 0);
          assert.equal(await page.locator('#levelChest').getAttribute('aria-busy'), null);
          assert.equal(await page.locator('body').evaluate(body => body.classList.contains('chest-collecting')), false);
          await tap(page, '#binderButton', mobile);
          await page.locator('#binderView').waitFor({ state: 'visible' });
          await tap(page, '#homeButton', mobile);
          await page.locator('#pouch').waitFor({ state: 'visible' });
          await page.screenshot({ path: path.join(output, `${label}-chest-reload.png`) });
          assert.deepEqual(errors, []);
          assert.deepEqual(warnings, []);
          checks.push('reload during chest flight preserves all committed rewards exactly once', 'input and navigation recover after interrupted chest animation');
          results.push({ label, scenario, testedAt, status: 'passed', checks, errors, warnings });
          console.log(`Passed ${label} ${scenario}`);
          continue;
        }
        // A short tear must spring back, keeping the same pending pack on reload.
        if (scenario === 'ten-pack') {
          await drag(page, '#pouch', mobile, 1, .18);
          await page.waitForTimeout(650);
          const pending = (await saved(page)).pending;
          assert.equal(pending.rest.length, 9);
          assert.equal((await saved(page)).draws, 0);
          await page.reload({ waitUntil: 'networkidle' });
          assert.deepEqual((await saved(page)).pending, pending);
          checks.push('partial tear cancellation and pending ten-card reload');
        }
        if (scenario === 'ten-pack') await drag(page, '#pouch', mobile, 1, 1);
        else await tap(page, '#pouch', mobile);
        await ready(page);
        const collected = await saved(page);
        assert.equal(collected.draws, 1);
        assert.equal(collected.keys.length, 10);
        assert.equal(collected.packs['base:10'], undefined);
        assert.equal(collected.packs['base:1'], 2);
        assert.equal(collected.pending, null);
        checks.push('collect ten cards and debit exactly one pack');
        for (let index = 0; index < 10; index++) {
          const expectedTier = scenario === 'rarity-upgrade-chest' ? fixture.cards[index].tier : null;
          if (expectedTier >= 3) {
            await page.locator('#urSplash.go').waitFor({ state: 'visible' });
            assert.equal(await page.locator('#urSplash b').innerText(), expectedTier === 3 ? 'SSR' : 'UR');
            await page.screenshot({ path: path.join(output, `${label}-reveal-${expectedTier}-splash.png`) });
            if (expectedTier === 4) {
              await page.waitForFunction(() => document.querySelector('#personCard').classList.contains('foil'));
              await page.screenshot({ path: path.join(output, `${label}-reveal-4-foil.png`) });
            }
          }
          await ready(page);
          assert.equal(await page.locator('#resultProgress').innerText(), `${index + 1} / 10`);
          assert.equal(await page.locator('#cardStack .stack-sheet').count(), 9 - index);
          const tier = await page.locator('#personCard').evaluate(card => Number(card.className.match(/reveal-(\d)/)?.[1]));
          if (scenario === 'rarity-upgrade-chest') {
            assert.equal(tier, fixture.cards[index].tier);
            // Wait for the effect tail too (CTA unlocks before SSR/UR finish).
            if (tier >= 3) await page.waitForFunction(() => document.querySelector('#dim').style.opacity === '0');
            assert.equal(await page.locator('#personCard').evaluate(c => c.classList.contains('foil') || c.classList.contains('dissolve')), false);
          }
          const bounds = await page.locator('#personCard').boundingBox();
          assert.ok(bounds.x >= -1 && bounds.x + bounds.width <= page.viewportSize().width + 1);
          reveals.push({ index: index + 1, tier, name: await page.locator('#personName').innerText() });
          if (index === 0 || tier >= 2) await page.screenshot({ path: path.join(output, `${label}-${scenario}-${index + 1}.png`) });
          assert.equal(await page.locator('#againLabel').innerText(), index < 9 ? '下一张' : '下一包');
          if (mobile && index % 2 === 0) await drag(page, '#personCard', true, -1);
          else await tap(page, '#againButton', mobile);
          if (index < 9) await page.waitForFunction(n => document.querySelector('#resultProgress').textContent === `${n} / 10`, index + 2);
        }
        await page.locator('#homeView').waitFor({ state: 'visible' });
        checks.push('all ten reveals, stack countdown and return home', mobile ? 'touch input and swipe/tap advancement' : 'mouse input and button advancement');
        if (scenario === 'rarity-upgrade-chest') {
          await settledUpgrade(page, mobile, output, label);
          const before = await saved(page), chests = before.chests;
          assert.ok(chests > 0);
          assert.equal(before.level.lv, chests + 1);
          assert.equal(Number(await page.locator('#chestBadge').innerText()), chests);
          await tap(page, '#levelChest', mobile);
          await page.waitForFunction(() => document.body.classList.contains('chest-collecting'));
          await page.screenshot({ path: path.join(output, `${label}-chest-flight.png`) });
          await page.waitForFunction(() => !document.body.classList.contains('chest-collecting'));
          assert.equal(await page.locator('#levelChest').getAttribute('aria-busy'), null);
          const after = await saved(page);
          const packCount = s => Object.values(s.packs).reduce((sum, n) => sum + n, 0);
          assert.equal(after.chests, 0);
          assert.equal(packCount(after) - packCount(before), chests);
          await page.screenshot({ path: path.join(output, `${label}-chest-finished.png`) });
          await tap(page, '#binderButton', mobile);
          await page.locator('#binderView').waitFor({ state: 'visible' });
          await tap(page, '#homeButton', mobile);
          await tap(page, '#pouch', mobile);
          await ready(page);
          assert.equal((await saved(page)).draws, 2);
          checks.push('SR/SSR/UR full effect tails', 'level animation and dismissible upgrade', 'all chest flights finish and rewards persist', 'navigation and next pack remain operable');
        }
        const final = await saved(page);
        await page.reload({ waitUntil: 'networkidle' });
        const restored = await saved(page);
        assert.deepEqual(restored.keys, final.keys);
        assert.deepEqual(restored.packs, final.packs);
        assert.deepEqual(restored.level, final.level);
        assert.equal(restored.chests, final.chests);
        assert.deepEqual(errors, []);
        assert.deepEqual(warnings, [], 'No animation recovery warnings');
        checks.push('final reload persistence');
        results.push({ label, scenario, testedAt, status: 'passed', checks, reveals, errors, warnings });
        console.log(`Passed ${label} ${scenario}`);
      } catch (error) {
        console.error(`${label} ${scenario}: ${error.message}`, errors, warnings);
        await page.screenshot({ path: path.join(output, `${label}-${scenario}-failure.png`) }).catch(() => {});
        results.push({ label, scenario, testedAt, status: 'failed', message: error.stack, checks, reveals, errors, warnings });
      } finally {
        await context.close();
        const retained = previous.filter(old => !results.some(result => result.label === old.label && result.scenario === old.scenario));
        fs.writeFileSync(checkpoint, JSON.stringify([...retained, ...results], null, 2));
      }
    }
  }
  return results;
};
module.exports.fixtures = fixtures;
