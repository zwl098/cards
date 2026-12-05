const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.CARDS_PLAYWRIGHT_MODULE || 'playwright');
const KEY = '100bcards-local-home-v2';
const origin = process.env.CARDS_TEST_ORIGIN || 'http://127.0.0.1:4180';
const output = path.resolve('previews/storage');
fs.mkdirSync(output, { recursive: true });
const initial = () => ({ keys: [], favorites: [], draws: 0, packs: { 'base:1': 10 }, sound: false,
  guideSeen: true, baseLimited: true, level: { lv: 10, charge: 0 } });
const raw = page => page.evaluate(key => localStorage.getItem(key), KEY);
const saved = async page => JSON.parse(await raw(page));
const errorsFor = page => { const errors = []; page.on('pageerror', error => errors.push(error.message)); return errors; };
async function newContext(browser, seed = JSON.stringify(initial())) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce', acceptDownloads: true });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === origin || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort();
  });
  if (seed !== null) await context.addInitScript(({ key, seed }) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, seed);
  }, { key: KEY, seed });
  return context;
}
async function go(page) { page.setDefaultTimeout(12000); await page.goto(origin, { waitUntil: 'networkidle' }); }
async function notice(page, expected) {
  await page.locator('#storageNotice[open]').waitFor({ state: 'visible' });
  assert.match(await page.locator('#storageTitle').innerText(), expected);
}
async function blockedInputCannotWrite(page) {
  const before = await raw(page);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#storageNotice').evaluate(el => el.open), true, 'Dismiss cannot enable unsafe saving');
  await page.evaluate(() => { document.querySelector('#soundButton').click(); document.querySelector('#pouch').click(); });
  assert.equal(await raw(page), before, 'Paused page cannot write through existing game handlers');
}

(async () => {
  const browser = await chromium.launch({ headless: true,
    ...(process.env.CARDS_CHROMIUM_EXECUTABLE ? { executablePath: process.env.CARDS_CHROMIUM_EXECUTABLE } : {}) });
  const results = [];
  try {
    {
      const context = await newContext(browser), owner = await context.newPage(), other = await context.newPage();
      const ownerErrors = errorsFor(owner), otherErrors = errorsFor(other);
      try {
        await go(owner);
        assert.equal((await saved(owner)).sound, false);
        await go(other); await notice(other, /另一页面/);
        await blockedInputCannotWrite(other);
        const box = await owner.locator('#pouch').boundingBox(); assert.ok(box);
        await owner.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await owner.waitForFunction(() => !document.querySelector('#resultView').hidden && !document.querySelector('.cta-row').classList.contains('waiting'));
        const afterDraw = await saved(owner);
        assert.equal(afterDraw.draws, 1); assert.equal(afterDraw.packs['base:1'], 9); assert.equal(afterDraw.keys.length, 1);
        await blockedInputCannotWrite(other);
        assert.deepEqual(await saved(other), afterDraw, 'Second tab cannot erase owner progress');
        await other.screenshot({ path: path.join(output, 'second-tab-paused.png') });
        await owner.close();
        await Promise.all([other.waitForNavigation({ waitUntil: 'networkidle' }), other.locator('#storageReload').click()]);
        await other.locator('#pouch').waitFor({ state: 'visible' });
        assert.equal(await other.locator('#storageNotice').evaluate(el => el.open), false);
        const resumed = await saved(other);
        assert.deepEqual(resumed.keys, afterDraw.keys); assert.equal(resumed.draws, 1); assert.equal(resumed.packs['base:1'], 9);
        assert.deepEqual(ownerErrors, []); assert.deepEqual(otherErrors, []);
        results.push({ scenario: 'two-tab-draw-and-resume', status: 'passed' });
      } finally { await context.close(); }
    }

    for (const corrupt of ['{"keys":[', 'null', '{}']) {
      const context = await newContext(browser, corrupt), page = await context.newPage(), errors = errorsFor(page);
      try {
        await go(page); await notice(page, /无法读取/);
        await blockedInputCannotWrite(page);
        assert.equal(await raw(page), corrupt);
        const downloadPromise = page.waitForEvent('download'); await page.locator('#storageExport').click();
        const download = await downloadPromise;
        assert.equal(fs.readFileSync(await download.path(), 'utf8'), corrupt, 'Export contains original recoverable bytes');
        await page.reload({ waitUntil: 'networkidle' }); await notice(page, /无法读取/);
        assert.equal(await raw(page), corrupt, 'Reload cannot overwrite malformed content');
        assert.deepEqual(errors, []);
        results.push({ scenario: 'corrupt-content-preserved-and-exported', content: corrupt, status: 'passed' });
      } finally { await context.close(); }
    }

    {
      const seed = JSON.stringify(initial()), context = await newContext(browser, null);
      await context.addInitScript(({ key, seed }) => {
        localStorage.setItem(key, seed);
        const originalGet = Storage.prototype.getItem;
        Storage.prototype.getItem = function(k) {
          if (k === key && !window.__allowRead) throw new DOMException('Storage read denied', 'SecurityError');
          return originalGet.call(this, k);
        };
      }, { key: KEY, seed });
      const page = await context.newPage(), errors = errorsFor(page);
      try {
        await go(page); await notice(page, /无法读取/);
        await page.keyboard.press('Escape');
        await page.evaluate(() => { document.querySelector('#soundButton').click(); window.__allowRead = true; });
        assert.equal(await raw(page), seed, 'Read failure never creates a new saved game');
        assert.equal(await page.locator('#storageRetry').isVisible(), false);
        assert.deepEqual(errors, []);
        results.push({ scenario: 'storage-read-error', status: 'passed' });
      } finally { await context.close(); }
    }

    {
      const favoriteKey = '91809083251:483';
      const seed = { ...initial(), keys: [favoriteKey], draws: 1, cardWishes: { [favoriteKey]: 4071 } };
      const context = await newContext(browser, JSON.stringify(seed)), page = await context.newPage(), errors = errorsFor(page);
      try {
        await go(page); await page.locator('#binderButton').click(); const before = await saved(page);
        await page.evaluate(key => {
          const originalSet = Storage.prototype.setItem;
          window.__denyWrite = true;
          Storage.prototype.setItem = function(k, value) {
            if (k === key && window.__denyWrite) throw new DOMException('Quota full', 'QuotaExceededError');
            return originalSet.call(this, k, value);
          };
        }, KEY);
        await page.locator(`[data-favorite="${favoriteKey}"]`).click(); await notice(page, /尚未保存/);
        assert.deepEqual(await saved(page), before);
        await page.screenshot({ path: path.join(output, 'write-error-paused.png') });
        await page.evaluate(() => { window.__denyWrite = false; });
        await page.locator('#storageRetry').click();
        await page.locator('#storageNotice').waitFor({ state: 'hidden' });
        assert.deepEqual(await saved(page), { ...before, favorites: [favoriteKey] }, 'Retry writes the actual unsaved action exactly once');
        await page.reload({ waitUntil: 'networkidle' });
        assert.deepEqual((await saved(page)).favorites, [favoriteKey]);
        assert.deepEqual(errors, []);
        results.push({ scenario: 'write-error-explicit-retry', status: 'passed' });
      } finally { await context.close(); }
    }

    {
      const context = await newContext(browser, JSON.stringify({ ...initial(), draws: 1, chests: 20 }));
      const page = await context.newPage(), errors = errorsFor(page);
      try {
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await go(page); const before = await saved(page);
        await page.evaluate(key => {
          const originalSet = Storage.prototype.setItem;
          window.__denyWrite = true;
          Storage.prototype.setItem = function(k, value) {
            if (k === key && window.__denyWrite) throw new DOMException('Quota full', 'QuotaExceededError');
            return originalSet.call(this, k, value);
          };
        }, KEY);
        await page.locator('#levelChest').waitFor({ state: 'visible' });
        // The chest deliberately wobbles forever; use an actual pointer at its current bounds.
        const box = await page.locator('#levelChest').boundingBox(); assert.ok(box);
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await notice(page, /尚未保存/);
        assert.equal(await page.evaluate(() => document.body.classList.contains('chest-collecting')), true);
        assert.deepEqual(await saved(page), before);
        await page.evaluate(() => { window.__denyWrite = false; });
        await page.locator('#storageRetry').click();
        await page.locator('#storageNotice').waitFor({ state: 'hidden' });
        const after = await saved(page), packCount = save => Object.values(save.packs).reduce((sum, n) => sum + n, 0);
        assert.equal(after.chests, 0);
        assert.equal(packCount(after) - packCount(before), 20, 'Retry during chest flight saves the entire batch once');
        await page.reload({ waitUntil: 'networkidle' });
        const reloaded = await saved(page);
        assert.equal(reloaded.chests, 0);
        assert.equal(packCount(reloaded), packCount(after));
        assert.deepEqual(errors, []);
        results.push({ scenario: 'chest-write-error-retry-during-flight', status: 'passed' });
      } finally { await context.close(); }
    }

    {
      const seed = JSON.stringify(initial()), context = await newContext(browser, seed);
      const page = await context.newPage(), errors = errorsFor(page);
      try {
        await page.route('**/storage.js', route => route.abort());
        await go(page); await notice(page, /保护暂时无法加载/);
        assert.equal(await raw(page), seed, 'A failed protection script must not fall back to unguarded writes');
        await page.evaluate(() => { document.querySelector('#soundButton').click(); document.querySelector('#pouch').click(); });
        assert.equal(await raw(page), seed);
        assert.deepEqual(errors, []);
        results.push({ scenario: 'protection-script-fails-closed', status: 'passed' });
      } finally { await context.close(); }
    }

    {
      const context = await newContext(browser), page = await context.newPage(), errors = errorsFor(page);
      try {
        await go(page);
        const external = { ...(await saved(page)), draws: 6, packs: { 'base:1': 4 } };
        await page.evaluate(({ key, value }) => localStorage.setItem(key, JSON.stringify(value)), { key: KEY, value: external });
        await page.evaluate(() => document.querySelector('#soundButton').click());
        await notice(page, /别处更新/);
        assert.deepEqual(await saved(page), external, 'Preflight prevents overwriting externally edited progress');
        await blockedInputCannotWrite(page);
        assert.deepEqual(errors, []);
        results.push({ scenario: 'external-content-change-before-action', status: 'passed' });
      } finally { await context.close(); }
    }
  } finally {
    fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify({ testedAt: new Date().toISOString(), browser: browser.version(), results }, null, 2));
    await browser.close();
  }
  console.log('PASS: real-page two-tab protection, resume, corrupt export, read denial, write retry and external conflict.');
})().catch(error => { console.error(error); process.exitCode = 1; });
