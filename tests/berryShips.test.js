
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getBoats, updateBoats, createBoat, boatChoices } from '../src/services/berryShips.js';
import shipyard from '../src/commands/Economy/shipyard.js';
import boat from '../src/commands/Tools/boat.js';
import { InteractionHelper } from '../src/utils/interactionHelper.js';

function database() {
  const rows = new Map();
  let queue = Promise.resolve();
  return {
    rows,
    async getStrict(key, fallback) { return structuredClone(rows.get(key) ?? fallback); },
    async get(key, fallback) { return structuredClone(rows.get(key) ?? fallback); },
    async set(key, value) { rows.set(key, structuredClone(value)); return true; },
    withTransaction(fn) {
      const run = queue.then(async () => {
        const staged = new Map([...rows].map(([k,v]) => [k, structuredClone(v)]));
        const connection = { async query(sql, args) {
          if (sql.includes('pg_advisory_xact_lock')) return { rows: [] };
          if (sql.startsWith('SELECT value')) return { rows: staged.has(args[0]) ? [{ value: staged.get(args[0]) }] : [] };
          if (sql.startsWith('INSERT INTO')) {
            staged.set(args[0], JSON.parse(args[1]));
            return { rows: [] };
          }
          throw new Error('Unexpected query: ' + sql);
        }};
        const result = await fn(connection);
        rows.clear();
        for (const [k,v] of staged) rows.set(k,v);
        return result;
      });
      queue = run.catch(() => {});
      return run;
    },
  };
}
const fleetKey = 'berry:boats:g:member';

test('legacy IDs are stable and concurrent additions preserve all ships', async () => {
  const db = database();
  const client = { db };
  db.rows.set(fleetKey, [{ name: 'Old', shipClass: 'caravel', quality: 'standard' }]);
  const before = await getBoats(client, 'g', 'member');
  assert.equal(before[0].id, (await getBoats(client, 'g', 'member'))[0].id);
  await Promise.all(Array.from({length: 12}, (_, i) => updateBoats(client, 'g', 'member', fleet => {
    fleet.push(createBoat({ name: 'Ship ' + i, shipClass: 'custom', quality: 'fast' }));
  })));
  const after = await getBoats(client, 'g', 'member');
  assert.equal(after.length, 13);
  assert.equal(after[0].id, before[0].id);
  assert.equal(new Set(after.map(x => x.id)).size, 13);
  await assert.rejects(updateBoats(client, 'g', 'member', fleet => { fleet.pop(); throw Error('failed'); }));
  assert.equal((await getBoats(client, 'g', 'member')).length, 13);
});

test('failed reads never become empty fleets or overwrite saved ships', async () => {
  const db = database();
  const client = { db };
  db.rows.set(fleetKey, [{ id: 'a', name: 'A' }]);
  db.getStrict = async () => { throw Error('database unavailable'); };
  await assert.rejects(getBoats(client, 'g', 'member'), /temporarily unavailable/);
  assert.deepEqual(await boatChoices({ guildId: 'g', user: { id: 'member' }, options: { getFocused: () => ({value: ''}) } }, client), []);
  assert.equal(db.rows.get(fleetKey)[0].name, 'A');
});

test('owner grant appears in recipient autocomplete and can start a voyage', async () => {
  const db = database();
  const client = { db, channels: {} };
  const originalDefer = InteractionHelper.safeDefer;
  const originalEdit = InteractionHelper.safeEditReply;
  InteractionHelper.safeDefer = async () => true;
  InteractionHelper.safeEditReply = async (_interaction, reply) => { _interaction.result = reply.content; return true; };
  try {
    const owner = {
      guild: {}, guildId: 'g', user: { id: '1180710788902703114' },
      options: {
        getSubcommand: () => 'grant',
        getString: name => ({ship_class: 'brigantine', quality: 'fast', name: 'Going Merry'})[name] ?? null,
        getInteger: () => null,
        getUser: () => ({ id: 'member', bot: false, toString: () => '<@member>' }),
      },
    };
    await shipyard.execute(owner, {}, client);
    assert.match(owner.result, /Ship granted/);
    const member = { guildId: 'g', guild: {}, user: { id: 'member', toString: () => '<@member>' } };
    const choices = await boatChoices({ ...member, options: { getFocused: () => ({value: 'Merry'}) } }, client);
    assert.equal(choices.length, 1);
    const location = id => ({ id, guildId: 'g', name: id, isTextBased: () => true, isDMBased: () => false });
    let posted = false;
    const forum = { id: 'forum', guildId: 'g', name: 'Forum', type: 15,
      threads: { create: async () => { posted = true; return { id: 'post' }; } } };
    member.options = {
      getSubcommand: () => 'start',
      getString: name => ({ boat: choices[0].value, crew_name: 'Crew' })[name] ?? null,
      getChannel: name => ({ from: location('A'), to: location('B'), forum })[name],
    };
    await boat.execute(member, {}, client);
    assert.equal(posted, true);
    assert.match(member.result, /Going Merry/);
  } finally {
    InteractionHelper.safeDefer = originalDefer;
    InteractionHelper.safeEditReply = originalEdit;
  }
});

