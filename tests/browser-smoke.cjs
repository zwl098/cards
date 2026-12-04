const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.CARDS_PLAYWRIGHT_MODULE || 'playwright');

const origin = 'http://127.0.0.1:4180';
const output = path.resolve('previews/acceptance');
fs.mkdirSync(output, { recursive: true });
async function settle(page) {
  await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.all(document.getAnimations().filter(animation => animation.effect.getComputedTiming().iterations !== Infinity).map(animation => animation.finished.catch(() => {})));
  });
}

(async () => {
  // A fresh, temporary browser context keeps the player's existing save untouched.
  const browser = await chromium.launch({ headless: true, ...(process.env.CARDS_CHROMIUM_EXECUTABLE ? { executablePath: process.env.CARDS_CHROMIUM_EXECUTABLE } : {}) });
  const results = [];
  try {
    for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
      const label = viewport.width === 390 ? 'mobile' : 'desktop';
      const context = await browser.newContext({ viewport, isMobile: label === 'mobile', hasTouch: label === 'mobile', acceptDownloads: true });
      await context.route('**/*', route => {
        const url = new URL(route.request().url());
        return url.origin === origin || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort();
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      page.setDefaultTimeout(15000);
      try {
        await page.goto(origin, { waitUntil: 'networkidle' });
        await page.evaluate(() => document.fonts.ready);
        await page.locator('#pouch').waitFor({ state: 'visible' });
        assert.equal(await page.locator('#gameTitle').innerText(), '1000亿分之一');
        await page.screenshot({ path: path.join(output, `${label}-home.png`) });
        const pack = await page.locator('#pouch').boundingBox();
        assert.ok(pack && pack.width > 0 && pack.height > 0);
        const x = pack.x + pack.width / 2, y = pack.y + pack.height / 2;
        if (label === 'mobile') await page.touchscreen.tap(x, y);
        else await page.mouse.click(x, y);
        await page.locator('#resultView').waitFor({ state: 'visible' });
        await page.locator('#personName').waitFor({ state: 'visible' });
        await page.waitForFunction(() => !document.querySelector('#personCard').classList.contains('hold') && !document.querySelector('.cta-row').classList.contains('waiting'));
        await settle(page);
        await page.screenshot({ path: path.join(output, `${label}-card.png`) });
        const cardBounds = await page.locator('#personCard').boundingBox();
        assert.ok(cardBounds.x >= 0 && cardBounds.x + cardBounds.width <= viewport.width + 1, 'Card fits viewport width');
        await page.locator('#favoriteButton').click();
        assert.equal(await page.locator('#favoriteButton').getAttribute('aria-pressed'), 'true');
        const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('100bcards-local-home-v2')));
        assert.equal(saved.keys.length, 1);
        assert.equal(saved.favorites.length, 1);
        assert.equal(saved.packs['base:1'], 9);
        await page.reload({ waitUntil: 'networkidle' });
        await page.locator('#binderButton').click();
        await page.locator('#binderView').waitFor({ state: 'visible' });
        await page.locator('#favoritesTab').click();
        assert.equal(await page.locator('#favoritesTab').getAttribute('aria-pressed'), 'true');
        assert.equal(await page.locator('[data-person]').count(), 1);
        await settle(page);
        await page.screenshot({ path: path.join(output, `${label}-collection.png`) });
        await page.locator('[data-person]').first().click();
        await page.locator('#shareButton').click();
        await page.locator('#dialog[open] .share-picture').waitFor({ state: 'visible' });
        const downloadPromise = page.waitForEvent('download');
        await page.locator('[data-share="save"]').click();
        const download = await downloadPromise;
        const giftImage = path.join(output, `${label}-shared-card.png`);
        await download.saveAs(giftImage);
        assert.ok(fs.statSync(giftImage).size > 1000, 'Share image downloaded');

        // A separate recipient context verifies the actual PNG decoder and confirmation UI.
        const receiver = await browser.newContext({ viewport });
        try {
          const seed = { ...saved, keys: [], favorites: [], gifted: [], cardWishes: {}, pending: null, guideSeen: true, level: { lv: 3, charge: 0, tints: [] }, trophy: null, giftDay: null };
          await receiver.addInitScript(value => {
            if (!localStorage.getItem('100bcards-local-home-v2')) localStorage.setItem('100bcards-local-home-v2', JSON.stringify(value));
          }, seed);
          const recipient = await receiver.newPage();
          recipient.on('pageerror', error => errors.push(error.message));
          recipient.setDefaultTimeout(20000);
          await recipient.goto(origin, { waitUntil: 'networkidle' });
          await recipient.locator('#giftButton').click();
          await recipient.locator('#giftFile').setInputFiles(giftImage);
          await recipient.locator('[data-gift="confirm"]').waitFor({ state: 'visible' });
          await recipient.locator('[data-gift="confirm"]').click();
          await recipient.locator('#personName').waitFor({ state: 'visible' });
          const received = await recipient.evaluate(() => JSON.parse(localStorage.getItem('100bcards-local-home-v2')));
          assert.deepEqual(received.keys, saved.keys, 'PNG import yields the same card');
          assert.deepEqual(received.gifted, saved.keys);
          assert.equal(received.giftDay.count, 1);
        } finally {
          await receiver.close();
        }
        assert.deepEqual(errors, [], 'No uncaught runtime errors');
        results.push({ label, status: 'passed', checks: ['homepage', 'open pack', 'card reveal', 'favorite', 'reload persistence', 'collection filter', 'share PNG download', 'gift PNG import and confirmation'], errors });
      } catch (error) {
        await page.screenshot({ path: path.join(output, `${label}-failure.png`) }).catch(() => {});
        results.push({ label, status: 'failed', message: error.message, errors });
      } finally {
        await context.close();
      }
    }
    results.push(...await require('./browser-flows.cjs')(browser, origin, output));
  } finally {
    await browser.close();
    fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify(results, null, 2));
  }
  console.log(JSON.stringify(results, null, 2));
  if (results.some(result => result.status !== 'passed')) process.exitCode = 1;
})().catch(error => { console.error(error); process.exitCode = 1; });
