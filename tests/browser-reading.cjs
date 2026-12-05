const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.CARDS_PLAYWRIGHT_MODULE || 'playwright');
const STORE = '100bcards-local-home-v2';
const origin = process.env.CARDS_TEST_ORIGIN || 'http://127.0.0.1:4180';
const output = path.resolve('previews/reading');
fs.mkdirSync(output, { recursive: true });

function fixtures() {
  const source = fs.readFileSync('app.js', 'utf8'), noop = () => {};
  const sandbox = { crypto: require('node:crypto').webcrypto, console,
    setTimeout: noop, clearTimeout: noop, requestAnimationFrame: noop, cancelAnimationFrame: noop,
    addEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }),
    navigator: { userAgent: 'reading-fixtures', platform: 'test', maxTouchPoints: 0, languages: ['zh-CN'] },
    localStorage: { getItem: () => null, setItem: noop }, document: { addEventListener: noop, hidden: false },
    window: {}, devicePixelRatio: 1, innerWidth: 1280, innerHeight: 720, performance: { now: () => 0 } };
  vm.runInNewContext(source.slice(0, source.lastIndexOf('/* ===================== presentation layer:')) + `
    const entries=[['91809083251:483',4071],['15498445635:439',147],['58897792085:515',0],['38313557718:398',0],
      ['71760918679:0',0],['15133542274:613',1760],['11834703655:6',0],['25980159933:95',1331],
      ['25254791940:634',103],['30311703226:0',0]];
    globalThis.fixture={fresh:save,cards:entries.map(([key,wishId])=>{
      const person=applyWish(loadPerson(key),wishId);
      return {key,wishId:person.wishId,queue:[],tier:person.tier,name:person.name,wish:person.wish,
        historical:!!person.historical,profile:historicalProfile(person.id)};
    })};
  })();`, sandbox, { timeout: 20000 });
  const fixture = JSON.parse(JSON.stringify(sandbox.fixture));
  assert.equal(fixture.cards[0].historical, false);
  assert.equal(fixture.cards[1].historical, false);
  assert.ok(fixture.cards[2].profile, 'Li Bai has authored context');
  assert.equal(fixture.cards[3].profile, null, 'Socrates covers missing authored context');
  return fixture;
}

const saved = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), STORE);
const economics = value => {
  const copy = structuredClone(value); delete copy.favorites; return copy;
};
async function ready(page) {
  await page.locator('#readPersonButton').waitFor({ state: 'visible' });
  await page.waitForFunction(() => !document.querySelector('#personCard').classList.contains('hold') &&
    !document.querySelector('.cta-row').classList.contains('waiting'));
}
async function tap(page, selector, mobile) {
  if (selector === '#pouch') {
    const box = await page.locator(selector).boundingBox(); assert.ok(box);
    const x = box.x + box.width / 2, y = box.y + box.height / 2;
    if (mobile) await page.touchscreen.tap(x, y); else await page.mouse.click(x, y);
  } else if (mobile) await page.locator(selector).tap(); else await page.locator(selector).click();
}
async function contextFor(browser, mobile, seed) {
  const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce', acceptDownloads: true });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === origin || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort();
  });
  // Seed once per independent context. Reloads exercise production persistence.
  await context.addInitScript(({ key, seed }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(seed));
  }, { key: STORE, seed });
  return context;
}

async function runReading(browser, fixture, mobile) {
  const label = mobile ? 'mobile' : 'desktop', seed = structuredClone(fixture.fresh);
  Object.assign(seed, { guideSeen: true, sound: false, draws: 4, keys: fixture.cards.slice(0, 4).map(c => c.key),
    cardWishes: Object.fromEntries(fixture.cards.slice(0, 4).map(c => [c.key, c.wishId])),
    favorites: [], level: { lv: 10, charge: 0 } });
  const context = await contextFor(browser, mobile, seed), page = await context.newPage(), errors = [];
  page.setDefaultTimeout(12000); page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(origin, { waitUntil: 'networkidle' });
    await page.locator('#binderButton').waitFor({ state: 'visible' });
    assert.equal((await saved(page)).sound, false, 'A saved mute remains off at startup');
    await page.reload({ waitUntil: 'networkidle' });
    assert.equal((await saved(page)).sound, false, 'A saved mute remains off after reload');
    await tap(page, '#binderButton', mobile);
    const checks = [];
    for (let i = 0; i < 4; i++) {
      const sample = fixture.cards[i];
      await tap(page, `[data-person="${sample.key}"]`, mobile); await ready(page);
      const before = await saved(page);
      const currentCard = await page.locator('#personCard').innerText();
      await tap(page, '#readPersonButton', mobile);
      await page.locator('#dialog.person-reading[open]').waitFor({ state: 'visible' });
      assert.equal(await page.locator('[data-reading-person]').getAttribute('data-reading-person'), sample.key);
      const text = await page.locator('[data-reading-person]').innerText();
      assert.ok(text.includes(sample.name));
      if (sample.wish) assert.ok(text.includes(sample.wish));
      assert.equal(await page.locator('[data-reading-insight]').count(), i === 1 ? 1 : 0);
      assert.equal(await page.locator('[data-reading-basis]').count(), i === 2 ? 1 : 0);
      assert.equal(await page.locator('[data-reading-source]').count(), i === 2 ? 1 : 0);
      if (i === 2) {
        assert.equal(await page.locator('[data-reading-source]').getAttribute('href'), sample.profile[5]);
        assert.match(await page.locator('[data-reading-note]').innerText(), /并非历史引语/);
      } else if (!sample.historical) assert.match(await page.locator('[data-reading-note]').innerText(), /不对应/);
      const bounds = await page.locator('#dialog').boundingBox(), viewport = page.viewportSize();
      assert.ok(bounds.x >= -1 && bounds.y >= -1 && bounds.x + bounds.width <= viewport.width + 1 && bounds.y + bounds.height <= viewport.height + 1, 'Reading panel fits viewport');
      assert.equal(await page.locator('#dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true, 'No horizontal reading overflow');
      assert.ok(await page.locator('.reading-wish blockquote').evaluate(el => parseFloat(getComputedStyle(el).fontSize)) >= 16, 'Wish remains readable');
      await page.screenshot({ path: path.join(output, `${label}-sample-${i}.png`) });
      assert.deepEqual(await saved(page), before, 'Opening and reading cannot change game progress');
      await tap(page, '[data-reading-favorite]', mobile);
      const afterFavorite = await saved(page);
      assert.ok(afterFavorite.favorites.includes(sample.key));
      assert.deepEqual(economics(afterFavorite), economics(before), 'Reading favorite cannot award or consume anything');
      if (i % 2) await tap(page, '[data-reading-close]', mobile); else await page.keyboard.press('Escape');
      await page.locator('#dialog').waitFor({ state: 'hidden' });
      assert.equal(await page.evaluate(() => document.activeElement.id), 'readPersonButton', 'Close returns keyboard focus');
      assert.equal(await page.locator('#favoriteButton').getAttribute('aria-pressed'), 'true');
      assert.equal(await page.locator('#personCard').innerText(), currentCard, 'Close preserves this card');
      await tap(page, '#readPersonButton', mobile);
      assert.equal(await page.locator('[data-reading-person]').innerText(), (text.replace('收藏这个人', '已收藏 · 取消收藏')), 'Repeated reading is stable apart from favorite state');
      await tap(page, '[data-reading-close]', mobile);
      await tap(page, '#resultBack', mobile);
      assert.equal(await page.locator(`[data-favorite="${sample.key}"]`).getAttribute('aria-pressed'), 'true');
      checks.push({ key: sample.key, name: sample.name, insight: i === 1, basis: i === 2 });
    }
    // Change language through the real settings UI, then revisit the same card.
    await tap(page, '#langButton', mobile);
    await tap(page, '[data-lang="en"]', mobile);
    await tap(page, `[data-person="${fixture.cards[0].key}"]`, mobile);
    assert.equal(await page.locator('#readingRow').isVisible(), false, 'New reading content is Chinese-only');
    assert.deepEqual(errors, []);
    return { label, scenario: 'reading-samples', status: 'passed', checks, errors };
  } catch (error) {
    await page.screenshot({ path: path.join(output, `${label}-failure.png`) }).catch(() => {});
    throw error;
  } finally { await context.close(); }
}

async function runQueue(browser, fixture, mobile) {
  const label = mobile ? 'mobile' : 'desktop', seed = structuredClone(fixture.fresh), [first, ...rest] = fixture.cards;
  Object.assign(seed, { guideSeen: true, sound: false, draws: 1, level: { lv: 10, charge: 0 },
    packs: { 'base:10': 1 }, currentPack: 'base:10',
    pending: { cards: [first.key], wishId: first.wishId, queue: [], pack: 'base:10', rest } });
  const context = await contextFor(browser, mobile, seed), page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message)); page.setDefaultTimeout(15000);
  try {
    await page.goto(origin, { waitUntil: 'networkidle' });
    await tap(page, '#pouch', mobile); await ready(page);
    assert.match(await page.locator('#resultProgress').innerText(), /1\s*\/\s*10/);
    const before = await saved(page);
    await tap(page, '#readPersonButton', mobile);
    assert.equal(await page.locator('[data-reading-person]').getAttribute('data-reading-person'), first.key);
    await tap(page, '[data-reading-close]', mobile);
    assert.match(await page.locator('#resultProgress').innerText(), /1\s*\/\s*10/);
    assert.deepEqual(await saved(page), before);
    await tap(page, '#againButton', mobile); await ready(page);
    assert.match(await page.locator('#resultProgress').innerText(), /2\s*\/\s*10/);
    await tap(page, '#readPersonButton', mobile);
    assert.equal(await page.locator('[data-reading-person]').getAttribute('data-reading-person'), rest[0].key, 'Reading did not consume or reorder the next card');
    await page.keyboard.press('Escape');
    assert.equal((await saved(page)).draws, before.draws);
    assert.deepEqual(errors, []);
    return { label, scenario: 'reading-ten-card-queue', status: 'passed', errors };
  } finally { await context.close(); }
}

(async () => {
  const fixture = fixtures(), results = [];
  const browser = await chromium.launch({ headless: true,
    ...(process.env.CARDS_CHROMIUM_EXECUTABLE ? { executablePath: process.env.CARDS_CHROMIUM_EXECUTABLE } : {}) });
  try {
    for (const mobile of [false, true]) {
      results.push(await runReading(browser, fixture, mobile));
      results.push(await runQueue(browser, fixture, mobile));
    }
  } finally {
    fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify({ testedAt: new Date().toISOString(), browser: browser.version(), results }, null, 2));
    await browser.close();
  }
  console.log('PASS: desktop/mobile reading samples, disclosure, readable layout, focus, favorites, language and ten-card queue.');
})().catch(error => { console.error(error); process.exitCode = 1; });
