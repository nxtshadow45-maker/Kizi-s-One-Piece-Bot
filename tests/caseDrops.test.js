import test from 'node:test';
import assert from 'node:assert/strict';
import { addInventoryCount, inventoryToken } from '../src/services/berryInventory.js';
import {
  CASE_BERRY_TOKEN,
  applyCaseClaim,
  applyCaseDeposit,
  listAvailableCaseDeposits,
} from '../src/services/caseDropModel.js';

function makeCase(threadId = 'thread-a') {
  return {
    id: 'case-' + threadId,
    guildId: 'guild-a',
    parentForumId: 'forum-a',
    threadId,
    status: 'open',
    deposits: [],
    history: [],
  };
}

function makeAccount(inventory = {}, inventoryMeta = {}, wallet = 0) {
  return { inventory: { ...inventory }, inventoryMeta: structuredClone(inventoryMeta), wallet };
}

function addTestItem(account, key, count, name, metadata = {}) {
  addInventoryCount(account, key, count, name, metadata);
}

test('deposit removes the selected quantity and preserves item metadata and depositor details', () => {
  const account = makeAccount();
  addTestItem(account, 'medical_kit', 3, 'Medical Kit', { rarity: 'rare', worth: 5000 });
  const caseRecord = makeCase();
  const result = applyCaseDeposit(caseRecord, account, {
    itemToken: inventoryToken('medical_kit'), amount: 1, userId: 'user-a', username: 'A',
    character: { characterId: 'char-a', characterName: 'Kaizen' }, depositId: 'deposit-a', now: 't1',
  });
  assert.equal(result.status, 'deposited');
  assert.equal(account.inventory.medical_kit, 2);
  assert.equal(result.deposit.itemMetadata.rarity, 'rare');
  assert.equal(result.deposit.depositorId, 'user-a');
  assert.equal(result.deposit.characterName, 'Kaizen');
});

test('a member cannot deposit an item they do not own', () => {
  const account = makeAccount();
  const caseRecord = makeCase();
  assert.throws(() => applyCaseDeposit(caseRecord, account, {
    itemToken: inventoryToken('missing'), amount: 1, userId: 'user-a',
  }), /no longer in your inventory/);
  assert.deepEqual(caseRecord.deposits, []);
  assert.deepEqual(account.inventory, {});
});

test('deposit quantity cannot exceed available inventory', () => {
  const account = makeAccount();
  addTestItem(account, 'pistol', 1, 'Pistol');
  const caseRecord = makeCase();
  assert.throws(() => applyCaseDeposit(caseRecord, account, {
    itemToken: inventoryToken('pistol'), amount: 2, userId: 'user-a',
  }), /only have 1/);
  assert.equal(account.inventory.pistol, 1);
  assert.equal(caseRecord.deposits.length, 0);
});

test('stackable deposits move exactly the requested amount', () => {
  const account = makeAccount();
  addTestItem(account, 'medical_kit', 8, 'Medical Kit');
  const caseRecord = makeCase();
  const { deposit } = applyCaseDeposit(caseRecord, account, {
    itemToken: inventoryToken('medical_kit'), amount: 5, userId: 'user-a',
  });
  assert.equal(account.inventory.medical_kit, 3);
  assert.equal(deposit.quantity, 5);
  assert.equal(deposit.remainingQuantity, 5);
});

test('multiple members can make distinct deposits into one case and posts stay isolated', () => {
  const first = makeAccount();
  const second = makeAccount();
  addTestItem(first, 'pistol', 1, 'Pistol');
  addTestItem(second, 'map', 1, 'Map');
  const caseA = makeCase('thread-a');
  const caseB = makeCase('thread-b');
  applyCaseDeposit(caseA, first, { itemToken: inventoryToken('pistol'), userId: 'user-a', depositId: 'a' });
  applyCaseDeposit(caseA, second, { itemToken: inventoryToken('map'), userId: 'user-b', depositId: 'b' });
  assert.equal(caseA.deposits.length, 2);
  assert.equal(caseA.deposits[1].depositorId, 'user-b');
  assert.equal(caseB.deposits.length, 0);
});

test('claim transfers the full remaining stack into the claimant inventory and preserves metadata', () => {
  const depositor = makeAccount();
  addTestItem(depositor, 'eternal_pose', 2, 'Eternal Pose', { rarity: 'epic', description: 'A route marker' });
  const caseRecord = makeCase();
  const { deposit } = applyCaseDeposit(caseRecord, depositor, {
    itemToken: inventoryToken('eternal_pose'), amount: 2, userId: 'user-a', depositId: 'pose',
  });
  const claimant = makeAccount();
  const result = applyCaseClaim(caseRecord, claimant, { depositId: deposit.id, userId: 'user-b', username: 'B' });
  assert.equal(result.status, 'claimed');
  assert.equal(claimant.inventory.eternal_pose, 2);
  assert.equal(claimant.inventoryMeta.eternal_pose.rarity, 'epic');
  assert.equal(deposit.remainingQuantity, 0);
  assert.equal(deposit.claimedBy, 'user-b');
});

test('a repeated or concurrent claim can only transfer the deposit once', async () => {
  const depositor = makeAccount();
  addTestItem(depositor, 'katana', 1, 'Katana');
  const caseRecord = makeCase();
  const { deposit } = applyCaseDeposit(caseRecord, depositor, {
    itemToken: inventoryToken('katana'), userId: 'user-a', depositId: 'blade',
  });
  const first = makeAccount();
  const second = makeAccount();
  const results = await Promise.all([
    Promise.resolve().then(() => applyCaseClaim(caseRecord, first, { depositId: deposit.id, userId: 'user-b' })),
    Promise.resolve().then(() => applyCaseClaim(caseRecord, second, { depositId: deposit.id, userId: 'user-c' })),
  ]);
  assert.equal(results.filter(result => result.status === 'claimed').length, 1);
  assert.equal(results.filter(result => result.status === 'unavailable').length, 1);
  assert.equal((first.inventory.katana || 0) + (second.inventory.katana || 0), 1);
});

test('storage chests cannot be nested inside item cases', () => {
  const account = makeAccount();
  addTestItem(account, 'owned_chest_123', 1, 'Storage Chest', { kind: 'chest', source: 'player_storage' });
  const caseRecord = makeCase();
  assert.throws(() => applyCaseDeposit(caseRecord, account, {
    itemToken: inventoryToken('owned_chest_123'), userId: 'user-a',
  }), /Storage chests cannot/);
  assert.equal(account.inventory.owned_chest_123, 1);
  assert.equal(caseRecord.deposits.length, 0);
});

test('replayed deposit confirmations do not charge the inventory twice', () => {
  const account = makeAccount();
  addTestItem(account, 'sabre', 2, 'Sabre');
  const caseRecord = makeCase();
  const options = { itemToken: inventoryToken('sabre'), amount: 1, userId: 'user-a', depositId: 'retry-safe' };
  assert.equal(applyCaseDeposit(caseRecord, account, options).status, 'deposited');
  assert.equal(applyCaseDeposit(caseRecord, account, options).status, 'already_recorded');
  assert.equal(account.inventory.sabre, 1);
  assert.equal(caseRecord.deposits.length, 1);
});

test('Berry deposits debit the wallet and a claim credits the claimant wallet', () => {
  const depositor = makeAccount({}, {}, 500000);
  const caseRecord = makeCase();
  const { deposit } = applyCaseDeposit(caseRecord, depositor, {
    itemToken: CASE_BERRY_TOKEN, amount: 125000, userId: 'user-a', depositId: 'berries',
  });
  const claimant = makeAccount({}, {}, 10);
  const result = applyCaseClaim(caseRecord, claimant, { depositId: deposit.id, userId: 'user-b' });
  assert.equal(depositor.wallet, 375000);
  assert.equal(claimant.wallet, 125010);
  assert.equal(result.status, 'claimed');
  assert.equal(listAvailableCaseDeposits(caseRecord).length, 0);
  assert.equal(caseRecord.status, 'empty');
});
