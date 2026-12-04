// Diagnostic benchmark, not a frame-rate assertion: use the same browser,
// viewport, GPU and machine load for before/after comparisons.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium } = require(process.env.CARDS_PLAYWRIGHT_MODULE || 'playwright');
const { fixtures } = require('./browser-flows.cjs');
const origin = 'http://127.0.0.1:4180';
const output = path.resolve('previews/performance');
const label = process.argv[2] || 'current';
if (!/^[a-z0-9-]+$/i.test(label)) throw new Error('Use a simple output label');
fs.mkdirSync(output, { recursive: true });

(async () => {
  const browser = await chromium.launch({ headless: true,
    ...(process.env.CARDS_CHROMIUM_EXECUTABLE ? { executablePath: process.env.CARDS_CHROMIUM_EXECUTABLE } : {}) });
  const fixturePath = path.join(output, 'fixture.json');
  const fixture = fs.existsSync(fixturePath) ? JSON.parse(fs.readFileSync(fixturePath, 'utf8')) : fixtures(), results = [];
  if (!fs.existsSync(fixturePath)) fs.writeFileSync(fixturePath, JSON.stringify(fixture, null, 2));
  try {
    for (let run = 1; run <= Number(process.env.CARDS_PERF_RUNS || 3); run++) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'no-preference' });
      try {
        const seed = structuredClone(fixture.fresh), [first, ...rest] = fixture.cards;
        Object.assign(seed, { guideSeen: true, sound: false, packs: { 'base:10': 2 }, currentPack: 'base:10',
          pending: { cards: [first.key], wishId: first.wishId, queue: first.queue, pack: 'base:10', rest: rest.slice(0, 2) } });
        await context.addInitScript(seed => {
          localStorage.setItem('100bcards-local-home-v2', JSON.stringify(seed));
          const data = window.__perf = { frames: [], tasks: [], packFrames: [], fitCalls: [], start: performance.now() };
          let previous;
          const frame = now => { if (previous !== undefined) data.frames.push({ at: now, ms: now - previous }); previous = now; requestAnimationFrame(frame); };
          requestAnimationFrame(frame);
          new PerformanceObserver(list => { for (const e of list.getEntries()) data.tasks.push({ at: e.startTime, ms: e.duration }); }).observe({ type: 'longtask', buffered: true });
        }, seed);
        await context.route('**/*', route => {
          const url = new URL(route.request().url());
          // Observe actual WebGL submissions as well as rAF: a smooth rAF clock
          // alone cannot detect a pack renderer that deliberately skips frames.
          if (url.origin === origin && url.pathname === '/app.js') {
            const source = fs.readFileSync('app.js', 'utf8')
              .replace('function drawPack3d(now){', 'function drawPack3d(now){window.__perf.packFrames.push(now);')
              .replace(/function fitCardText\([^)]*\)\{/, '$&window.__perf.fitCalls.push(performance.now());');
            return route.fulfill({ contentType: 'application/javascript', body: source });
          }
          return url.origin === origin || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort();
        });
        const page = await context.newPage(), errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const cdp = await context.newCDPSession(page);
        await cdp.send('Performance.enable');
        await cdp.send('Profiler.enable');
        async function sample(name, action, duration) {
          const start = await page.evaluate(() => performance.now());
          const before = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
          await cdp.send('Profiler.start');
          await action();
          await page.waitForTimeout(duration);
          const { profile } = await cdp.send('Profiler.stop');
          const after = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(m => [m.name, m.value]));
          const data = await page.evaluate(start => {
            const frames = window.__perf.frames.filter(f => f.at - f.ms >= start).map(f => f.ms).sort((a, b) => a - b);
            const tasks = window.__perf.tasks.filter(t => t.at >= start);
            const pack = window.__perf.packFrames.filter(t => t >= start);
            const intervals = pack.slice(1).map((t, i) => t - pack[i]).sort((a, b) => a - b);
            return { frames: frames.length, p50: frames[Math.floor(frames.length * .5)], p95: frames[Math.floor(frames.length * .95)],
              max: frames.at(-1), over25: frames.filter(ms => ms > 25).length, over50: frames.filter(ms => ms > 50).length,
              packDraws: pack.length, packP50: intervals[Math.floor(intervals.length * .5)], packP95: intervals[Math.floor(intervals.length * .95)],
              fitCalls: window.__perf.fitCalls.filter(t => t >= start).length,
              longTasks: tasks.length, longTaskMs: tasks.reduce((n, t) => n + t.ms, 0) };
          }, start);
          const nodes = new Map(profile.nodes.map(n => [n.id, n.callFrame])), costs = new Map();
          (profile.samples || []).forEach((id, i) => { const f = nodes.get(id); if (!f?.url?.endsWith('/app.js')) return;
            const key = `${f.functionName || '(anonymous)'}:${f.lineNumber + 1}`;
            costs.set(key, (costs.get(key) || 0) + (profile.timeDeltas[i] || 0) / 1000); });
          const row = { run, name, ...data, scriptMs: (after.ScriptDuration - before.ScriptDuration) * 1000,
            layoutMs: (after.LayoutDuration - before.LayoutDuration) * 1000,
            styleMs: (after.RecalcStyleDuration - before.RecalcStyleDuration) * 1000,
            layoutCount: after.LayoutCount - before.LayoutCount,
            hotFunctions: [...costs].sort((a, b) => b[1] - a[1]).slice(0, 12) };
          results.push(row); console.log(JSON.stringify(row));
          fs.writeFileSync(path.join(output, `${label}-run${run}-${name}-cpu.json`), JSON.stringify(profile));
        }
        await page.goto(origin, { waitUntil: 'domcontentloaded' });
        await page.locator('#pouch').waitFor({ state: 'visible' });
        await sample('pack-intro', async () => {}, 2400);
        await sample('open-reveal', async () => {
          const box = await page.locator('#pouch').boundingBox();
          await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        }, 3500);
        const ready = () => page.waitForFunction(() => !document.querySelector('#personCard').classList.contains('hold') &&
          !document.querySelector('.cta-row').classList.contains('waiting') && !document.querySelector('#cardStage').classList.contains('advancing'));
        await ready();
        for (const name of ['flip-r', 'flip-sr']) {
          await sample(name, () => page.locator('#againButton').click(), 4200);
          await ready();
        }
        await page.screenshot({ path: path.join(output, `${label}-run${run}-card.png`) });
        const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('100bcards-local-home-v2')));
        assert.equal(saved.pending, null);
        assert.equal(saved.keys.length, 3);
        assert.deepEqual(errors, []);
        // Exercise the new input scheduling and fit-cache invalidation using
        // real DOM/layout. These checks run after the measured animation windows.
        const tilt = await page.evaluate(async () => {
          const card = document.querySelector('#personCard');
          const original = card.getBoundingClientRect.bind(card);
          const box = original(); let reads = 0;
          card.getBoundingClientRect = () => { reads++; return original(); };
          for (let i = 0; i < 100; i++) card.dispatchEvent(new PointerEvent('pointermove', { clientX: box.x + 30 + i, clientY: box.y + 50 }));
          await new Promise(resolve => requestAnimationFrame(resolve));
          const tilted = card.classList.contains('tilting');
          card.dispatchEvent(new PointerEvent('pointermove', { clientX: box.x + 40, clientY: box.y + 50 }));
          card.dispatchEvent(new PointerEvent('pointerleave'));
          await new Promise(resolve => requestAnimationFrame(resolve));
          const reset = !card.classList.contains('tilting');
          delete card.getBoundingClientRect;
          return { reads, tilted, reset };
        });
        assert.deepEqual(tilt, { reads: 1, tilted: true, reset: true }, 'Pointer burst is coalesced and leave cancels pending tilt');
        for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 1000 }]) {
          await page.setViewportSize(viewport);
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          const fits = await page.locator('.record-content').evaluate(content => {
            const last = content.lastElementChild;
            return last.offsetTop + last.offsetHeight <= content.clientHeight - parseFloat(getComputedStyle(content).paddingBottom) + 3;
          });
          assert.ok(fits, 'Card text still fits after resizing');
        }
        await page.locator('#againButton').click();
        await page.locator('#pouch').waitFor({ state: 'visible' });
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 2, mobile: false });
        await page.waitForFunction(() => {
          const canvas = document.querySelector('#pack3d');
          return canvas.width === Math.round(canvas.clientWidth * devicePixelRatio);
        });
        await cdp.detach();
      } finally { await context.close(); }
    }
  } finally {
    fs.writeFileSync(path.join(output, `${label}.json`), JSON.stringify({ label, testedAt: new Date().toISOString(), browser: browser.version(), viewport: '1440x1000', results }, null, 2));
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
