const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.CARDS_PLAYWRIGHT_MODULE || 'playwright');
const STORE = '100bcards-local-home-v2';
const origin = process.env.CARDS_TEST_ORIGIN || 'http://127.0.0.1:4180';
const output = path.resolve('previews/encounters');
fs.mkdirSync(output, { recursive: true });

// Seed real generated people in isolated browser storage. No production UI,
// timers, animations, economy functions or encounter handlers are replaced.
function fixtures() {
  const source = fs.readFileSync('app.js', 'utf8'), noop = () => {};
  const sandbox = { crypto: require('node:crypto').webcrypto, console,
    setTimeout: noop, clearTimeout: noop, requestAnimationFrame: noop, cancelAnimationFrame: noop,
    addEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }),
    navigator: { userAgent: 'encounter-fixtures', platform: 'test', maxTouchPoints: 0, languages: ['zh-CN'] },
    localStorage: { getItem: () => null, setItem: noop }, document: { addEventListener: noop, hidden: false },
    window: {}, devicePixelRatio: 1, innerWidth: 1280, innerHeight: 720, performance: { now: () => 0 } };
  if (fs.existsSync('encounters.js')) vm.runInNewContext(fs.readFileSync('encounters.js', 'utf8'), sandbox);
  vm.runInNewContext(source.slice(0, source.lastIndexOf('/* ===================== presentation layer:')) + `
    const entries=[['19688370750:240',2605],['30523426749:240',5509],['93952949375:240',2625],
      ['91809083251:483',4071],['58897792085:515',0],['71760918679:0',0],
      ['15133542274:613',1760],['11834703655:6',0],['25980159933:95',1331],['30311703226:0',0]];
    globalThis.fixture={fresh:save,cards:entries.map(([key,wishId])=>{
      const person=applyWish(loadPerson(key),wishId);
      return {key,wishId:person.wishId,queue:[],tier:person.tier,name:person.name,wish:person.wish,
        historical:!!person.historical,person};
    })};
  })();`, sandbox, { timeout: 20000 });
  const fixture = JSON.parse(JSON.stringify(sandbox.fixture));
  for (const person of fixture.cards.slice(0, 3)) assert.equal(person.historical, false);
  assert.equal(fixture.cards[4].historical, true);
  assert.ok(!fixture.cards[5].wish);
  return fixture;
}

const saved = page => page.evaluate(key => JSON.parse(localStorage.getItem(key)), STORE);
const economicState = value => {
  const copy = structuredClone(value); delete copy.encounters; delete copy.favorites; return copy;
};
const journeys = value => value.encounters?.journeys || {};
const recordCount = value => Object.values(journeys(value)).filter(journey => journey.savedAt !== null).length;
const membersOf = journey => journey.members.map(member => ({ key: member.key, person: member.person }));
function seedFor(fixture, cards = fixture.cards.slice(0, 1)) {
  return { ...structuredClone(fixture.fresh), guideSeen: true, sound: false, draws: cards.length,
    keys: cards.map(card => card.key), cardWishes: Object.fromEntries(cards.map(card => [card.key, card.wishId])),
    favorites: [], level: { lv: 10, charge: 0 } };
}
async function contextFor(browser, seed, mobile = false) {
  const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 },
    isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce', acceptDownloads: true });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === origin || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort();
  });
  await context.addInitScript(({ key, seed }) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(seed));
  }, { key: STORE, seed });
  return context;
}
async function go(page, protectedSave = false) {
  page.setDefaultTimeout(12000);
  await page.goto(origin, { waitUntil: 'networkidle' });
  if (protectedSave) await page.locator('#storageNotice[open]').waitFor({ state: 'visible' });
  else await page.locator('#binderButton').waitFor({ state: 'visible' });
}
async function tap(page, selector, mobile) {
  if (selector === '#pouch') {
    const box = await page.locator(selector).boundingBox(); assert.ok(box);
    if (mobile) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  } else if (mobile) await page.locator(selector).tap(); else await page.locator(selector).click();
}
async function ready(page) {
  await page.locator('#readPersonButton').waitFor({ state: 'visible' });
  await page.waitForFunction(() => !document.querySelector('#personCard').classList.contains('hold') &&
    !document.querySelector('.cta-row').classList.contains('waiting') &&
    !document.querySelector('#cardStage').classList.contains('advancing'));
}
async function openSource(page, key, mobile) {
  await tap(page, '#binderButton', mobile);
  await tap(page, `[data-person="${key}"]`, mobile); await ready(page);
  await tap(page, '#readPersonButton', mobile);
  await page.locator('#dialog.person-reading[open]').waitFor({ state: 'visible' });
}
async function start(page, mobile) {
  await tap(page, '[data-encounter-start]', mobile);
  await page.locator('#dialog.wish-encounter[open]').waitFor({ state: 'visible' });
}
async function assertFits(page, label) {
  const bounds = await page.locator('#dialog').boundingBox(), viewport = page.viewportSize();
  assert.ok(bounds.x >= -1 && bounds.y >= -1 && bounds.x + bounds.width <= viewport.width + 1 &&
    bounds.y + bounds.height <= viewport.height + 1, `${label}: panel fits the viewport`);
  assert.equal(await page.locator('#dialog').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true,
    `${label}: no horizontal panel overflow`);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true,
    `${label}: no horizontal page overflow`);
}
async function assertRevealedPerson(page, index) {
  const name = await page.locator('[data-encounter-member]').nth(index).locator('.encounter-name').boundingBox();
  const panel = await page.locator('#dialog').boundingBox();
  const actions = await page.locator('.encounter-actions').boundingBox();
  assert.ok(name && name.y >= panel.y - 1 && name.y + name.height <= actions.y + 1,
    'The newly revealed person is visible above the actions without manually searching below the source card');
}
async function assertMembers(page, journey, visible = journey.step) {
  if (page.viewportSize().width >= 1200) {
    const bounds = await page.locator('#dialog').boundingBox();
    assert.ok(bounds.width >= (visible === 3 ? 900 : 700),
      'Desktop comparisons keep enough width for the original wishes, including after full reading');
  }
  const actual = await page.locator('[data-encounter-member]').evaluateAll(elements => elements.map(el => ({
    key: el.getAttribute('data-encounter-member'), text: el.textContent,
    status: el.querySelector('[data-encounter-status]')?.textContent,
  })));
  assert.deepEqual(actual.map(member => member.key), journey.members.slice(0, visible).map(member => member.key));
  const current = await saved(page);
  for (let i = 0; i < actual.length; i++) {
    const person = journey.members[i].person;
    assert.ok(actual[i].text.includes(person.name));
    assert.ok(actual[i].text.includes(person.wish), 'Actual original wish remains visible in comparison');
    assert.ok(actual[i].text.includes(person.role), 'The life difference includes an actual occupation');
    assert.match(actual[i].status || '', current.keys.includes(journey.members[i].key) ? /已收录/ : /仅遇见/);
  }
}
async function readMember(page, journey, index, mobile, escape = false) {
  const before = await saved(page), step = journey.step;
  await tap(page, `[data-encounter-read="${index}"]`, mobile);
  await page.locator('#dialog.person-reading[open]').waitFor({ state: 'visible' });
  const member = journey.members[index], owns = before.keys.includes(member.key);
  assert.equal(await page.locator('[data-reading-person]').getAttribute('data-reading-person'), member.key);
  const text = await page.locator('[data-reading-person]').innerText();
  assert.ok(text.includes(member.person.name)); assert.ok(text.includes(member.person.wish));
  assert.equal(await page.locator('[data-reading-favorite]').count(), owns ? 1 : 0,
    'Visitors have no collection action');
  assert.equal(await page.locator('#dialog [data-encounter-start]').count(), 0,
    'Reading a member cannot branch into another journey');
  assert.equal(await page.locator('#dialog [data-share], #dialog #shareButton, #dialog [data-gift]').count(), 0,
    'Visitor reading offers no share or gift action');
  if (!owns) {
    assert.match(text, /仅遇见/);
    const actions = await page.locator('#dialog button').allTextContents();
    assert.ok(actions.every(action => !/收藏|分享|送礼|领取|兑换/.test(action)),
      'Visitors expose only reading and returning actions');
  }
  await assertFits(page, `member ${index}`);
  if (escape) await page.keyboard.press('Escape'); else await tap(page, '[data-reading-close]', mobile);
  await page.locator('#dialog.wish-encounter[open]').waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-encounter-read')), String(index),
    'Closing full reading restores focus to this member');
  assert.equal(journeys(await saved(page))[journey.sourceKey].step, step, 'Reading returns to the same step');
  await assertMembers(page, journey);
  assert.deepEqual(await saved(page), before, 'Full reading never saves or awards anything');
}
async function closeToCard(page) {
  for (let i = 0; i < 3 && await page.locator('#dialog').evaluate(el => el.open); i++) await page.keyboard.press('Escape');
  await page.locator('#dialog').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.activeElement.id), 'readPersonButton');
}

async function runJourney(browser, fixture, mobile) {
  const label = mobile ? 'mobile' : 'desktop', key = fixture.cards[0].key;
  const context = await contextFor(browser, seedFor(fixture), mobile), page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await go(page); const loaded = await saved(page);
    await openSource(page, key, mobile);
    assert.deepEqual(await saved(page), loaded, 'Merely showing an entry does not fix a journey');
    await start(page, mobile);
    const initial = await saved(page), journey = journeys(initial)[key];
    assert.ok(journey); assert.equal(journey.step, 2); assert.equal(journey.savedAt, null);
    assert.equal(journey.members.length, 3, 'All three members are fixed at first opening');
    assert.equal(new Set(journey.members.map(member => member.person.id)).size, 3);
    assert.equal(journey.members[0].key, key);
    for (const member of journey.members.slice(1)) {
      assert.equal(member.person.tier, 0); assert.equal(!!member.person.historical, false);
      assert.ok(!initial.keys.includes(member.key));
    }
    assert.deepEqual(economicState(initial), economicState(loaded), 'Start changes only encounter data');
    assert.equal(recordCount(initial), 0, 'Starting is not saving a record');
    await assertMembers(page, journey); await assertFits(page, label);
    if (mobile) await assertRevealedPerson(page, 1);
    await page.screenshot({ path: path.join(output, `${label}-second-person.png`) });
    await readMember(page, journey, 1, mobile, true);
    await page.keyboard.press('Escape');
    await page.locator('#dialog.person-reading[open]').waitFor({ state: 'visible' });
    assert.equal(await page.evaluate(() => document.activeElement.hasAttribute('data-encounter-start')), true,
      'Closing a journey restores its source reading and the original start button');
    await closeToCard(page);
    await tap(page, '#resultBack', mobile);
    assert.equal(await page.locator('#encounterRecordsButton').isVisible(), true);
    assert.match(await page.locator('#encounterRecordsButton').innerText(), /0/);
    await tap(page, '#encounterRecordsButton', mobile);
    assert.equal(await page.locator('[data-encounter-record]').count(), 0,
      'An unfinished journey does not appear among saved records');
    await page.keyboard.press('Escape');
    await page.locator('#dialog').waitFor({ state: 'hidden' });
    await page.reload({ waitUntil: 'networkidle' });
    await openSource(page, key, mobile); await start(page, mobile);
    assert.deepEqual(membersOf(journeys(await saved(page))[key]), membersOf(journey), 'Refresh preserves the hidden third person too');
    assert.equal(journeys(await saved(page))[key].step, 2);
    if (mobile) await assertRevealedPerson(page, 1);
    await tap(page, '[data-encounter-next]', mobile);
    const complete = journeys(await saved(page))[key];
    assert.equal(complete.step, 3); assert.equal(complete.savedAt, null);
    assert.deepEqual(membersOf(complete), membersOf(journey));
    await assertMembers(page, complete); await assertFits(page, `${label} complete`);
    if (mobile) {
      for (const viewport of [{ width: 320, height: 568 }, { width: 844, height: 390 }]) {
        await page.setViewportSize(viewport); await assertFits(page, `${viewport.width}x${viewport.height}`);
        await page.screenshot({ path: path.join(output, `${label}-${viewport.width}x${viewport.height}.png`) });
      }
      await page.setViewportSize({ width: 390, height: 844 });
    }
    await page.screenshot({ path: path.join(output, `${label}-three-people.png`) });
    for (let index = 0; index < 3; index++) await readMember(page, complete, index, mobile, index === 2);
    await tap(page, '[data-encounter-save]', mobile);
    const afterSave = await saved(page), stored = journeys(afterSave)[key];
    assert.ok(Number.isFinite(stored.savedAt) && stored.savedAt > 0);
    assert.equal(recordCount(afterSave), 1);
    assert.deepEqual(economicState(afterSave), economicState(loaded), 'Reveal, save and reading preserve every economic field');
    assert.deepEqual(membersOf(stored), membersOf(journey));
    const saveAgain = page.locator('[data-encounter-save]');
    if (await saveAgain.count() && await saveAgain.isEnabled()) await tap(page, '[data-encounter-save]', mobile);
    assert.deepEqual(await saved(page), afterSave, 'Repeated save neither duplicates the record nor changes its timestamp');
    await closeToCard(page); await tap(page, '#resultBack', mobile);
    const countBefore = await page.locator('#binderCount').innerText();
    await tap(page, '#encounterRecordsButton', mobile);
    assert.equal(await page.locator('[data-encounter-record]').count(), 1);
    await page.screenshot({ path: path.join(output, `${label}-records.png`) });
    await tap(page, `[data-encounter-record="${key}"]`, mobile);
    await page.locator('#dialog.wish-encounter[open]').waitFor({ state: 'visible' });
    await assertMembers(page, stored);
    for (let index = 0; index < 3; index++) await readMember(page, stored, index, mobile, index === 1);
    assert.deepEqual(await saved(page), afterSave, 'Record replay is read only');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('data-encounter-record')), key,
      'Closing a recorded journey restores the selected record');
    await page.keyboard.press('Escape'); await page.locator('#dialog').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.activeElement.id), 'encounterRecordsButton');
    assert.equal(await page.locator('#binderCount').innerText(), countBefore, 'Records do not inflate the binder count');
    await page.reload({ waitUntil: 'networkidle' }); await tap(page, '#binderButton', mobile);
    await tap(page, '#encounterRecordsButton', mobile);
    await tap(page, `[data-encounter-record="${key}"]`, mobile); await assertMembers(page, stored);
    assert.deepEqual(journeys(await saved(page))[key], stored, 'Saved journey survives full reload unchanged');
    assert.deepEqual(errors, []);
    return { result: { label, scenario: 'fixed-journey-records-read-and-layout', status: 'passed',
      members: journey.members.map(member => ({ key: member.key, name: member.person.name, year: member.person.year,
        role: member.person.role, wish: member.person.wish })), errors }, saved: afterSave };
  } catch (error) {
    await page.screenshot({ path: path.join(output, `${label}-failure.png`) }).catch(() => {}); throw error;
  } finally { await context.close(); }
}

async function runOwnedAndExcluded(browser, fixture, previous) {
  const key = fixture.cards[0].key, sample = fixture.cards.slice(0, 3);
  const context = await contextFor(browser, seedFor(fixture, sample)), page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await go(page); await openSource(page, key, false); await start(page, false);
    const journey = journeys(await saved(page))[key];
    assert.deepEqual(new Set(journey.members.map(member => member.key)), new Set(sample.map(card => card.key)),
      'Two suitable owned people take priority over visitors');
    await assertMembers(page, journey); assert.deepEqual(errors, []);
  } finally { await context.close(); }
  const grown = structuredClone(previous), existing = journeys(grown)[key];
  const visitor = existing.members[1]; grown.keys.push(visitor.key); grown.cardWishes[visitor.key] = visitor.person.wishId;
  const grownContext = await contextFor(browser, grown), grownPage = await grownContext.newPage();
  try {
    await go(grownPage); await openSource(grownPage, key, false); await start(grownPage, false);
    assert.deepEqual(membersOf(journeys(await saved(grownPage))[key]), membersOf(existing),
      'Newly collected cards cannot replace fixed members or their wishes');
    await assertMembers(grownPage, existing);
    await readMember(grownPage, existing, 1, false);
  } finally { await grownContext.close(); }
  const excluded = [fixture.cards[6], fixture.cards[4], fixture.cards[5]],
    excludedContext = await contextFor(browser, seedFor(fixture, excluded));
  const excludedPage = await excludedContext.newPage();
  try {
    await go(excludedPage);
    for (const card of excluded) {
      await openSource(excludedPage, card.key, false);
      assert.equal(await excludedPage.locator('[data-encounter-start]').count(), 0,
        'Unsupported wish, historical person and no-wish card have no journey entry');
      await closeToCard(excludedPage); await tap(excludedPage, '#resultBack', false);
    }
    await tap(excludedPage, '#langButton', false); await tap(excludedPage, '[data-lang="en"]', false);
    assert.equal(await excludedPage.locator('#encounterRecordsButton').isVisible(), false, 'Encounter records are Chinese-only');
  } finally { await excludedContext.close(); }
  return { scenario: 'owned-priority-new-ownership-exclusions-and-language', status: 'passed' };
}

async function runWriteProtection(browser, fixture) {
  const key = fixture.cards[0].key, context = await contextFor(browser, seedFor(fixture));
  const page = await context.newPage(), errors = []; page.on('pageerror', error => errors.push(error.message));
  try {
    await go(page); await openSource(page, key, false); const before = await saved(page);
    await page.evaluate(key => {
      const original = Storage.prototype.setItem; window.__denyEncounterWrite = true;
      Storage.prototype.setItem = function(k, value) {
        if (k === key && window.__denyEncounterWrite) throw new DOMException('Quota full', 'QuotaExceededError');
        return original.call(this, k, value);
      };
    }, STORE);
    await tap(page, '[data-encounter-start]', false);
    await page.locator('#storageNotice[open]').waitFor({ state: 'visible' });
    assert.match(await page.locator('#storageTitle').innerText(), /尚未保存/);
    assert.deepEqual(await saved(page), before, 'Failed journey write preserves the disk save');
    const downloadEvent = page.waitForEvent('download'); await page.locator('#storageExport').click();
    const downloaded = await downloadEvent;
    const unsaved = JSON.parse(fs.readFileSync(await downloaded.path(), 'utf8'));
    assert.equal(journeys(unsaved)[key].members.length, 3, 'Backup includes the unsaved fixed members');
    await page.evaluate(() => { window.__denyEncounterWrite = false; }); await page.locator('#storageRetry').click();
    await page.locator('#storageNotice').waitFor({ state: 'hidden' });
    assert.deepEqual(journeys(await saved(page))[key], journeys(unsaved)[key], 'Retry saves the same journey exactly once');
    assert.deepEqual(economicState(await saved(page)), economicState(before));
    await tap(page, '[data-encounter-start]', false);
    await page.locator('#dialog.wish-encounter[open]').waitFor({ state: 'visible' });
    const beforeNext = await saved(page);
    await page.evaluate(() => { window.__denyEncounterWrite = true; });
    await tap(page, '[data-encounter-next]', false);
    await page.locator('#storageNotice[open]').waitFor({ state: 'visible' });
    assert.deepEqual(await saved(page), beforeNext, 'Failed third-person write preserves the earlier disk step');
    await page.evaluate(() => { window.__denyEncounterWrite = false; }); await page.locator('#storageRetry').click();
    await page.locator('#storageNotice').waitFor({ state: 'hidden' });
    const afterNext = await saved(page);
    assert.equal(journeys(afterNext)[key].step, 3);
    assert.equal(await page.locator('[data-encounter-next]').count(), 0,
      'Retry updates the visible step along with the in-memory step');
    await assertMembers(page, journeys(afterNext)[key]);
    assert.equal(await page.locator('[data-encounter-save]').isVisible(), true);
    await page.evaluate(() => { window.__denyEncounterWrite = true; });
    await tap(page, '[data-encounter-save]', false);
    await page.locator('#storageNotice[open]').waitFor({ state: 'visible' });
    assert.deepEqual(await saved(page), afterNext, 'Failed record write leaves the earlier unsaved journey on disk');
    const saveDownloadEvent = page.waitForEvent('download'); await page.locator('#storageExport').click();
    const pendingRecord = JSON.parse(fs.readFileSync(await (await saveDownloadEvent).path(), 'utf8'));
    assert.equal(recordCount(pendingRecord), 1, 'Recovery backup includes the unsaved record action');
    await page.evaluate(() => { window.__denyEncounterWrite = false; }); await page.locator('#storageRetry').click();
    await page.locator('#storageNotice').waitFor({ state: 'hidden' });
    assert.deepEqual(journeys(await saved(page))[key], journeys(pendingRecord)[key]);
    assert.equal(await page.locator('[data-encounter-save]').count(), 0, 'Retry visibly confirms the record was saved');
    assert.match(await page.locator('#encounterRecordsButton').innerText(), /1/);
    assert.deepEqual(economicState(await saved(page)), economicState(before));
    await page.reload({ waitUntil: 'networkidle' });
    assert.deepEqual(journeys(await saved(page))[key], journeys(pendingRecord)[key]);
    assert.deepEqual(errors, []);
    return { scenario: 'start-reveal-save-write-failures-export-and-explicit-retry', status: 'passed', errors };
  } finally { await context.close(); }
}

async function runQueue(browser, fixture, mobile) {
  const label = mobile ? 'mobile' : 'desktop', [first, ...rest] = fixture.cards;
  const seed = { ...seedFor(fixture, []), draws: 1, packs: { 'base:10': 1 }, currentPack: 'base:10',
    pending: { cards: [first.key], wishId: first.wishId, queue: [], pack: 'base:10', rest } };
  const context = await contextFor(browser, seed, mobile), page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await go(page); await tap(page, '#pouch', mobile); await ready(page);
    assert.match(await page.locator('#resultProgress').innerText(), /1\s*\/\s*10/);
    const before = await saved(page), card = await page.locator('#personCard').innerText();
    await tap(page, '#readPersonButton', mobile); await start(page, mobile);
    await tap(page, '[data-encounter-next]', mobile); await tap(page, '[data-encounter-save]', mobile);
    await closeToCard(page);
    assert.equal(await page.locator('#personCard').innerText(), card);
    assert.match(await page.locator('#resultProgress').innerText(), /1\s*\/\s*10/);
    assert.deepEqual(economicState(await saved(page)), economicState(before), 'Encounter preserves the pending ten-card queue');
    await tap(page, '#againButton', mobile); await ready(page);
    assert.match(await page.locator('#resultProgress').innerText(), /2\s*\/\s*10/);
    await tap(page, '#readPersonButton', mobile);
    assert.equal(await page.locator('[data-reading-person]').getAttribute('data-reading-person'), rest[0].key);
    assert.deepEqual(errors, []);
    return { label, scenario: 'encounter-preserves-ten-card-position-and-next-person', status: 'passed', errors };
  } finally { await context.close(); }
}

async function runInvalidEncounterProtection(browser, fixture) {
  const seed = seedFor(fixture);
  seed.encounters = { version: 1, journeys: { [fixture.cards[0].key]: { version: 1, members: [] } } };
  const context = await contextFor(browser, seed), page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await go(page, true);
    assert.match(await page.locator('#storageTitle').innerText(), /无法读取/);
    assert.deepEqual(await saved(page), seed, 'A malformed encounter cannot be silently dropped or replace the old save');
    await page.keyboard.press('Escape');
    await page.evaluate(() => document.querySelector('#soundButton').click());
    assert.deepEqual(await saved(page), seed);
    const downloadEvent = page.waitForEvent('download'); await page.locator('#storageExport').click();
    assert.equal(fs.readFileSync(await (await downloadEvent).path(), 'utf8'), JSON.stringify(seed),
      'Recovery exports the exact original save, including damaged encounter data');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
  const failedContext = await contextFor(browser, seedFor(fixture)), failedPage = await failedContext.newPage();
  const failedErrors = []; failedPage.on('pageerror', error => failedErrors.push(error.message));
  try {
    await failedPage.route('**/encounters.js', route => route.abort());
    await go(failedPage, true);
    assert.match(await failedPage.locator('#storageTitle').innerText(), /加载/);
    assert.deepEqual(await saved(failedPage), seedFor(fixture), 'Missing encounter code fails closed without rewriting data');
    assert.deepEqual(failedErrors, []);
  } finally { await failedContext.close(); }
  return { scenario: 'malformed-encounters-and-missing-module-preserve-save', status: 'passed' };
}

(async () => {
  const fixture = fixtures(), results = [];
  const browser = await chromium.launch({ headless: true,
    ...(process.env.CARDS_CHROMIUM_EXECUTABLE ? { executablePath: process.env.CARDS_CHROMIUM_EXECUTABLE } : {}) });
  try {
    let previous;
    for (const mobile of [false, true]) {
      const run = await runJourney(browser, fixture, mobile); results.push(run.result); previous = run.saved;
      results.push(await runQueue(browser, fixture, mobile));
    }
    results.push(await runOwnedAndExcluded(browser, fixture, previous));
    results.push(await runWriteProtection(browser, fixture));
    results.push(await runInvalidEncounterProtection(browser, fixture));
  } finally {
    fs.writeFileSync(path.join(output, 'results.json'), JSON.stringify({ testedAt: new Date().toISOString(), browser: browser.version(), results }, null, 2));
    await browser.close();
  }
  console.log('PASS: fixed encounter journeys, guest separation, records, replay, economic invariance, focus, desktop/mobile layout and protected writes.');
})().catch(error => { console.error(error); process.exitCode = 1; });
