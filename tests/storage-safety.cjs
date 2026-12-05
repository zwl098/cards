const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { create, validSave } = require('../storage.js');
const encounters = require('../encounters.js');

const KEY = '100bcards-local-home-v2';
const fresh = () => ({ keys: [], favorites: [], draws: 0, packs: { 'base:1': 10 }, sound: false });
const encode = value => JSON.stringify(value);

// Model an exclusive, nonblocking Web Lock held until its callback completes.
// Separate guards share the lock manager and disk, as same-origin tabs do.
function environment(initial = null) {
  const disk = new Map(initial === null ? [] : [[KEY, initial]]);
  const owners = new Set();
  const faults = { read: false, write: false };
  const storage = {
    getItem(key) { if (faults.read) throw new Error('read denied'); return disk.get(key) ?? null; },
    setItem(key, value) { if (faults.write) throw new Error('quota exceeded'); disk.set(key, value); },
  };
  const locks = {
    request(name, options, callback) {
      assert.equal(options.mode, 'exclusive');
      assert.equal(options.ifAvailable, true);
      if (owners.has(name)) return Promise.resolve(callback(null));
      owners.add(name);
      return Promise.resolve().then(() => callback({ name, mode: 'exclusive' })).finally(() => owners.delete(name));
    },
  };
  function tab(custom = {}) {
    const listeners = new Map();
    const events = { addEventListener(type, callback) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(callback);
    } };
    const guard = create(KEY, { storage, locks, events, ...custom });
    return { guard, dispatch(type, event = {}) { for (const fn of listeners.get(type) ?? []) fn(event); } };
  }
  return { disk, faults, tab, owners };
}
const turn = () => new Promise(resolve => setImmediate(resolve));

function encounterFixture() {
  const source = fs.readFileSync('app.js', 'utf8'), noop = () => {};
  const sandbox = { crypto: require('node:crypto').webcrypto, console,
    setTimeout: noop, clearTimeout: noop, requestAnimationFrame: noop, cancelAnimationFrame: noop,
    addEventListener: noop, matchMedia: () => ({ matches: false, addEventListener: noop }),
    navigator: { userAgent: 'storage-encounter-fixture', platform: 'test', maxTouchPoints: 0, languages: ['zh-CN'] },
    localStorage: { getItem: () => null, setItem: noop }, document: { addEventListener: noop, hidden: false },
    CardsEncounters: encounters, window: {}, devicePixelRatio: 1, innerWidth: 1280, innerHeight: 720, performance: { now: () => 0 } };
  vm.runInNewContext(source.slice(0, source.lastIndexOf('/* ===================== presentation layer:')) + `
    globalThis.people=['19688370750:240','30523426749:240','93952949375:240'].map(loadPerson);
  })();`, sandbox, { timeout: 20000 });
  const people = JSON.parse(JSON.stringify(sandbox.people));
  const journey = encounters.plan(people[0], [people[1]], people.slice(1));
  assert.ok(journey);
  const base = { ...fresh(), keys: people.slice(0, 2).map(person => person.id + ':' + person.age),
    favorites: [journey.sourceKey], draws: 4, packs: { 'base:1': 6, 'base:10': 1 },
    level: { lv: 3, charge: 2 }, pity: { off: false, boost: .2 }, pitySR: { off: false, boost: .1 }, urPity: 4,
    giftDay: { day: '2026-12-04', count: 2 }, gifted: [], wishHistory: [2605, 5509],
    cardWishes: { [journey.sourceKey]: 2605, [journey.members[1].key]: 5509 }, pending: null };
  return { base, started: { ...structuredClone(base), encounters: { version: 1, journeys: { [journey.sourceKey]: journey } } } };
}

(async () => {
  {
    const env = environment(), { guard } = env.tab();
    assert.equal((await guard.acquire()).kind, 'ready', 'A missing save is a new player');
    assert.equal(guard.read(), null);
    assert.equal(env.disk.has(KEY), false, 'Reading does not fabricate a saved game');
    assert.equal(guard.write(encode(fresh())), true);
    assert.equal(JSON.parse(env.disk.get(KEY)).sound, false);
    assert.equal((await guard.acquire()).kind, 'ready', 'Repeated acquire is harmless');
    guard.suspend(); await turn();
  }

  {
    const original = fresh();
    Object.assign(original, { pending: { cards: ['91809083251:483'], rest: [] },
      gifted: [], level: { lv: 3, charge: 2 }, giftDay: { day: '2026-12-04', count: 1 } });
    const env = environment(encode(original)), a = env.tab(), b = env.tab();
    assert.equal((await a.guard.acquire()).kind, 'ready');
    assert.equal((await b.guard.acquire()).kind, 'busy', 'Only one tab can write');
    const stale = JSON.parse(b.guard.read());
    const next = structuredClone(original);
    Object.assign(next, { keys: ['91809083251:483'], favorites: ['91809083251:483'], draws: 1,
      packs: { 'base:1': 9 }, pending: null, level: { lv: 3, charge: 3 } });
    assert.equal(a.guard.write(encode(next)), true);
    stale.sound = true;
    assert.equal(b.guard.write(encode(stale)), false, 'A stale settings change cannot erase a draw');
    assert.deepEqual(JSON.parse(env.disk.get(KEY)), next, 'Cards, packs, pending, rewards and quotas survive');
    b.dispatch('storage', { key: KEY });
    assert.equal(b.guard.status().kind, 'conflict');
    a.guard.suspend(); await turn();
    assert.equal((await b.guard.acquire()).kind, 'conflict', 'Gaining the lock does not legalize a stale snapshot');
    assert.equal(b.guard.write(encode(stale)), false);
    b.guard.suspend(); await turn();
    const reloaded = env.tab();
    assert.equal((await reloaded.guard.acquire()).kind, 'ready');
    assert.deepEqual(JSON.parse(reloaded.guard.read()), next, 'A fresh tab resumes the latest game');
    reloaded.guard.suspend(); await turn();
  }

  for (const raw of ['{"keys":[', 'null', '[]', 'true', '42', '{}',
    encode({ ...fresh(), keys: 'bad' }), encode({ ...fresh(), favorites: null }),
    encode({ ...fresh(), draws: -1 }), encode({ ...fresh(), packs: [] }), encode({ ...fresh(), sound: 'false' })]) {
    const env = environment(raw), { guard } = env.tab();
    assert.equal((await guard.acquire()).kind, 'corrupt', `Reject invalid saved content: ${raw}`);
    assert.throws(() => guard.read());
    assert.equal(guard.write(encode(fresh())), false, 'Startup cannot replace invalid content with a new game');
    assert.equal((await guard.acquire()).kind, 'corrupt');
    assert.equal(env.disk.get(KEY), raw, 'Preserve exact recoverable bytes');
    guard.suspend(); await turn();
  }

  {
    const { base, started } = encounterFixture();
    assert.equal(validSave(base), true, 'Legacy saves need no encounter field');
    assert.equal(validSave(started), true, 'Natural full snapshots pass the same guard as the game');
    const noModel = {};
    vm.runInNewContext(fs.readFileSync('storage.js', 'utf8'), noModel);
    assert.equal(noModel.CardsStorage.validSave(base), true);
    assert.equal(noModel.CardsStorage.validSave(started), false, 'A missing encounter validator cannot silently rewrite encounter data');

    for (const damage of [
      value => { value.encounters.version = 99; },
      value => { value.encounters.journeys = null; },
      value => { Object.values(value.encounters.journeys)[0].members.pop(); },
      value => { value.keys.shift(); },
      value => { value.keys.pop(); },
      value => { const journey = Object.values(value.encounters.journeys)[0]; journey.members[2].person.tier = 1; },
      value => { const journey = Object.values(value.encounters.journeys)[0]; journey.members[2].person.attributes = null; },
      value => { const journey = Object.values(value.encounters.journeys)[0]; journey.members[0].ownedAtStart = false; },
      value => { const journey = Object.values(value.encounters.journeys)[0]; journey.savedAt = Date.now(); },
    ]) {
      const broken = structuredClone(started); damage(broken);
      assert.equal(validSave(broken), false);
      const raw = JSON.stringify(broken, null, 2) + '\n', env = environment(raw), { guard } = env.tab();
      assert.equal((await guard.acquire()).kind, 'corrupt', 'Damaged encounter records pause the whole save');
      assert.equal(guard.status().raw, raw, 'Backup retains the exact encounter and card bytes');
      assert.throws(() => guard.read());
      assert.equal(guard.write(encode(base)), false, 'Startup cannot erase bad records by replacing them with a legacy-shaped save');
      assert.equal(env.disk.get(KEY), raw);
      guard.suspend(); await turn();
    }

    const before = encode(base), env = environment(before), writer = env.tab();
    assert.equal((await writer.guard.acquire()).kind, 'ready');
    const opened = encode(started);
    assert.equal(writer.guard.write(opened), true, 'First opening persists all three members before the last reveal');
    const completed = structuredClone(started), journey = Object.values(completed.encounters.journeys)[0];
    journey.step = 3; journey.savedAt = Date.UTC(2026, 11, 4, 10);
    const latest = encode(completed);
    env.faults.write = true;
    assert.equal(writer.guard.write(latest), false);
    assert.equal(writer.guard.status().kind, 'write-error');
    assert.equal(env.disk.get(KEY), opened, 'A failed completion save leaves the prior fixed journey intact');
    const other = env.tab();
    assert.equal((await other.guard.acquire()).kind, 'busy');
    assert.equal(other.guard.write(before), false, 'Another tab cannot remove encounter records during a failed save');
    env.faults.write = false;
    assert.equal(writer.guard.retry(latest), true, 'Explicit retry writes the complete snapshots and saved marker together');
    assert.equal(writer.guard.retry(latest), false, 'An already successful retry does not run again');
    assert.equal(env.disk.get(KEY), latest);
    assert.deepEqual((({ encounters: ignored, ...economy }) => economy)(completed), base,
      'Journey persistence changes no cards, packs, wishes, experience, pity or gift quota');
    other.guard.suspend(); writer.guard.suspend(); await turn();
    const reloaded = env.tab();
    assert.equal((await reloaded.guard.acquire()).kind, 'ready');
    assert.deepEqual(JSON.parse(reloaded.guard.read()), completed, 'A new page reads the same full snapshots, order, wish text, reveal step and saved marker');
    assert.equal(Object.values(JSON.parse(reloaded.guard.read()).encounters.journeys).filter(item => item.savedAt !== null).length, 1);
    reloaded.guard.suspend(); await turn();
  }

  {
    const before = encode(fresh()), env = environment(before), { guard } = env.tab();
    env.faults.read = true;
    assert.equal((await guard.acquire()).kind, 'read-error');
    assert.throws(() => guard.read());
    assert.equal(guard.write(encode({ ...fresh(), draws: 9 })), false);
    assert.equal(env.disk.get(KEY), before);
    env.faults.read = false;
    assert.equal(guard.status().kind, 'read-error', 'An unrelated write attempt cannot clear read failure');
    guard.suspend(); await turn();
  }

  {
    const before = encode(fresh()), env = environment(before), { guard } = env.tab();
    await guard.acquire();
    const next = encode({ ...fresh(), draws: 1, packs: { 'base:1': 9 } });
    env.faults.write = true;
    assert.equal(guard.write(next), false);
    assert.equal(guard.status().kind, 'write-error');
    assert.equal(env.disk.get(KEY), before);
    assert.equal(guard.write(next), false, 'A failed save remains blocked');
    env.faults.write = false;
    assert.equal(guard.retry(next), true, 'Explicit retry can persist unsaved progress');
    assert.equal(env.disk.get(KEY), next);
    assert.equal(guard.status().kind, 'ready');
    guard.suspend(); await turn();
  }

  {
    const before = encode(fresh()), env = environment(before), { guard } = env.tab();
    await guard.acquire();
    env.faults.write = true; guard.write(encode({ ...fresh(), draws: 1 }));
    env.faults.write = false;
    const external = encode({ ...fresh(), draws: 7, packs: { 'base:1': 3 } });
    env.disk.set(KEY, external);
    assert.equal(guard.retry(encode({ ...fresh(), draws: 1 })), false, 'Retry must recheck external changes');
    assert.equal(guard.status().kind, 'conflict');
    assert.equal(env.disk.get(KEY), external);
    guard.suspend(); await turn();
  }

  {
    const env = environment(encode(fresh())), tab = env.tab();
    await tab.guard.acquire();
    tab.dispatch('storage', { key: 'unrelated-setting' });
    assert.equal(tab.guard.status().kind, 'ready');
    env.disk.delete(KEY);
    tab.dispatch('storage', { key: null });
    assert.equal(tab.guard.status().kind, 'conflict', 'Clearing storage cannot silently create a new game');
    assert.equal(tab.guard.write(encode(fresh())), false);
    assert.equal(env.disk.has(KEY), false);
    tab.guard.suspend(); await turn();
  }

  {
    const env = environment(encode(fresh())), tab = env.tab();
    await tab.guard.acquire();
    tab.dispatch('pagehide'); await turn();
    assert.equal(tab.guard.write(encode({ ...fresh(), draws: 2 })), false, 'A suspended page cannot save');
    assert.equal(env.owners.size, 0, 'Page hide releases the lock');
    tab.dispatch('pageshow', { persisted: true }); await turn();
    assert.equal(tab.guard.status().kind, 'ready', 'BFCache resumes only after reacquiring');
    tab.guard.suspend(); await turn();
    const next = encode({ ...fresh(), draws: 4 }); env.disk.set(KEY, next);
    tab.dispatch('pageshow', { persisted: true }); await turn();
    assert.equal(tab.guard.status().kind, 'conflict', 'BFCache cannot restore an obsolete writer');
    assert.equal(env.disk.get(KEY), next);
    tab.guard.suspend(); await turn();
  }

  {
    const env = environment(encode(fresh())), tab = env.tab();
    const pending = tab.guard.acquire();
    tab.guard.suspend();
    assert.equal((await pending).kind, 'suspended', 'Late lock callback cannot reactivate a departed page');
    await turn();
    assert.equal(env.owners.size, 0, 'Canceled acquisition does not leak the writer lock');
    assert.equal(tab.guard.write(encode({ ...fresh(), draws: 2 })), false);
    assert.equal((await tab.guard.acquire()).kind, 'ready');
    tab.guard.suspend(); await turn();
  }

  {
    const before = encode(fresh()), env = environment(before), tab = env.tab();
    await tab.guard.acquire();
    const unsaved = encode({ ...fresh(), draws: 1 });
    env.faults.write = true; assert.equal(tab.guard.write(unsaved), false);
    env.faults.write = false;
    tab.dispatch('pagehide'); await turn();
    tab.dispatch('pageshow', { persisted: true }); await turn();
    assert.equal(tab.guard.status().kind, 'write-error', 'BFCache cannot clear unsaved progress warnings');
    assert.equal(env.disk.get(KEY), before);
    assert.equal(tab.guard.write(unsaved), false);
    assert.equal(tab.guard.retry(unsaved), true);
    assert.equal(env.disk.get(KEY), unsaved);
    tab.guard.suspend(); await turn();
  }

  {
    const before = encode(fresh()), env = environment(before), tab = env.tab();
    await tab.guard.acquire();
    const unsaved = encode({ ...fresh(), draws: 2 });
    env.faults.write = true; tab.guard.write(unsaved); env.faults.write = false;
    tab.guard.suspend(); await turn();
    const other = env.tab(); assert.equal((await other.guard.acquire()).kind, 'ready');
    assert.equal((await tab.guard.acquire()).kind, 'busy');
    tab.guard.suspend();
    other.guard.suspend(); await turn();
    assert.equal((await tab.guard.acquire()).kind, 'write-error', 'A busy interval cannot discard an earlier write failure');
    assert.equal(tab.guard.retry(unsaved), true);
    assert.equal(env.disk.get(KEY), unsaved);
    tab.guard.suspend(); await turn();
  }

  {
    const raw = encode(fresh()), env = environment(raw), { guard } = env.tab({ locks: {} });
    assert.equal((await guard.acquire()).kind, 'unsupported');
    assert.equal(guard.read(), raw);
    assert.equal(guard.write(encode({ ...fresh(), draws: 1 })), false, 'Missing locks fail closed');
    assert.equal(env.disk.get(KEY), raw);
  }
  console.log('PASS: exclusive writer, stale snapshots, encounter preservation and roundtrip, invalid saves, read/write failures, safe retry and page lifecycle.');
})().catch(error => { console.error(error); process.exitCode = 1; });
