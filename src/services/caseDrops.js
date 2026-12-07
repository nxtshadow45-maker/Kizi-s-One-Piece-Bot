import { randomUUID } from 'node:crypto';
import { pgConfig } from '../config/database/postgres.js';
import { BotConfig } from '../config/bot.js';
import { DEFAULT_ECONOMY_DATA } from '../utils/constants.js';
import { normalizeEconomyData } from '../utils/schemas.js';
import { addInventoryCount, findInventoryEntry, removeInventoryCount } from './berryInventory.js';

export const CASE_BERRY_TOKEN = 'case_wallet_berries';
const CASE_KEY_PREFIX = 'berry:item-cases:';

export function getItemCaseKey(guildId, threadId) {
  return CASE_KEY_PREFIX + guildId + ':' + threadId;
}

function economyDefaults() {
  return {
    ...DEFAULT_ECONOMY_DATA,
    wallet: BotConfig.economy?.startingBalance ?? DEFAULT_ECONOMY_DATA.wallet,
  };
}

function parseJsonObject(value, fallback = {}) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {}
  }
  return fallback;
}

function normalizeCaseRecord(value, guildId, parentForumId, threadId) {
  const raw = parseJsonObject(value, null);
  if (!raw) return null;
  if (raw.guildId !== guildId || raw.threadId !== threadId) return null;
  return {
    ...raw,
    parentForumId: raw.parentForumId || parentForumId,
    deposits: Array.isArray(raw.deposits) ? raw.deposits : [],
    history: Array.isArray(raw.history) ? raw.history : [],
    status: raw.status || 'open',
  };
}

function getCharacterSnapshot(account) {
  const character = account?.activeCharacter || account?.selectedCharacter || account?.character || {};
  return {
    characterId: account?.characterId || account?.activeCharacterId || character.id || null,
    characterName: account?.characterName || character.name || null,
  };
}

function createCaseRecord(guildId, parentForumId, threadId) {
  return {
    id: randomUUID(),
    guildId,
    parentForumId,
    threadId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: 'open',
    deposits: [],
    history: [],
  };
}

export function listAvailableCaseDeposits(caseRecord) {
  return (caseRecord?.deposits || []).filter(deposit =>
    Number.isSafeInteger(deposit.remainingQuantity) && deposit.remainingQuantity > 0,
  );
}

export function applyCaseDeposit(caseRecord, account, {
  depositId = randomUUID(),
  itemToken,
  amount = 1,
  userId,
  username = 'Unknown member',
  character = getCharacterSnapshot(account),
  now = new Date().toISOString(),
}) {
  if (!Number.isSafeInteger(amount) || amount < 1) throw new Error('Choose a valid deposit quantity.');
  if (caseRecord.deposits.some(entry => entry.id === depositId)) {
    return { status: 'already_recorded', deposit: caseRecord.deposits.find(entry => entry.id === depositId) };
  }

  let deposit;
  if (itemToken === CASE_BERRY_TOKEN) {
    const wallet = Number(account.wallet || 0);
    if (!Number.isSafeInteger(wallet) || wallet < amount) throw new Error('You do not have that many Berries.');
    account.wallet = wallet - amount;
    deposit = {
      id: depositId,
      caseId: caseRecord.id,
      kind: 'berry',
      itemId: CASE_BERRY_TOKEN,
      itemName: 'Berries',
      quantity: amount,
      remainingQuantity: amount,
      itemMetadata: { kind: 'berry' },
      depositorId: userId,
      depositorName: username,
      ...character,
      depositedAt: now,
      claims: [],
    };
  } else {
    const item = findInventoryEntry(account, itemToken);
    if (!item) throw new Error('That item is no longer in your inventory. Select it again.');
    if (item.metadata?.kind === 'chest' || item.metadata?.source === 'player_storage'
      || item.key.startsWith('owned_chest_')) {
      throw new Error('Storage chests cannot be put inside an item case.');
    }
    if (item.count < amount) throw new Error('You only have ' + item.count + ' × ' + item.name + '.');
    if (!removeInventoryCount(account, item.key, amount)) {
      throw new Error('That quantity is no longer available in your inventory.');
    }
    deposit = {
      id: depositId,
      caseId: caseRecord.id,
      kind: 'item',
      itemId: item.key,
      itemName: item.name,
      quantity: amount,
      remainingQuantity: amount,
      itemMetadata: structuredClone(item.metadata || {}),
      depositorId: userId,
      depositorName: username,
      ...character,
      depositedAt: now,
      claims: [],
    };
  }

  caseRecord.deposits.push(deposit);
  caseRecord.history.push({
    type: 'deposit',
    depositId,
    userId,
    username,
    itemName: deposit.itemName,
    quantity: amount,
    createdAt: now,
  });
  caseRecord.status = 'open';
  caseRecord.updatedAt = now;
  return { status: 'deposited', deposit };
}

export function applyCaseClaim(caseRecord, account, {
  depositId,
  userId,
  username = 'Unknown member',
  now = new Date().toISOString(),
}) {
  const deposit = caseRecord.deposits.find(entry => entry.id === depositId);
  if (!deposit || !Number.isSafeInteger(deposit.remainingQuantity) || deposit.remainingQuantity < 1) {
    return { status: 'unavailable' };
  }

  const amount = deposit.remainingQuantity;
  if (deposit.kind === 'berry') {
    const wallet = Number(account.wallet || 0);
    if (!Number.isSafeInteger(wallet + amount)) {
      throw new Error('Your Berry balance is too large to receive this deposit.');
    }
    account.wallet = wallet + amount;
  } else {
    if (!deposit.itemId || !deposit.itemName) throw new Error('This case item has invalid inventory data.');
    addInventoryCount(
      account,
      deposit.itemId,
      amount,
      deposit.itemName,
      structuredClone(deposit.itemMetadata || {}),
    );
  }

  deposit.remainingQuantity = 0;
  deposit.claimedBy = userId;
  deposit.claimedByName = username;
  deposit.claimedAt = now;
  deposit.claims ||= [];
  deposit.claims.push({ userId, username, quantity: amount, claimedAt: now });
  caseRecord.history.push({
    type: 'claim',
    depositId,
    userId,
    username,
    itemName: deposit.itemName,
    quantity: amount,
    createdAt: now,
  });
  caseRecord.status = listAvailableCaseDeposits(caseRecord).length ? 'open' : 'empty';
  caseRecord.updatedAt = now;
  return { status: 'claimed', deposit, quantity: amount };
}

function assertPersistentDatabase(client) {
  if (!client?.db || typeof client.db.withTransaction !== 'function'
    || typeof client.db.isDegraded === 'function' && client.db.isDegraded()) {
    throw new Error('Case deposits and claims require the persistent database. Please try again later.');
  }
}

async function lockCase(connection, guildId, threadId) {
  const key = getItemCaseKey(guildId, threadId);
  await connection.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
  const result = await connection.query(
    `SELECT value FROM ${pgConfig.tables.temp_data}
     WHERE key = $1 AND (expires_at IS NULL OR expires_at > NOW())
     FOR UPDATE`,
    [key],
  );
  return { key, value: result.rows[0]?.value ?? null };
}

async function loadAccountForUpdate(connection, guildId, userId) {
  const defaults = economyDefaults();
  await connection.query(
    `INSERT INTO ${pgConfig.tables.guilds} (id, created_at)
     VALUES ($1, CURRENT_TIMESTAMP) ON CONFLICT (id) DO NOTHING`,
    [guildId],
  );
  await connection.query(
    `INSERT INTO ${pgConfig.tables.users} (id, created_at)
     VALUES ($1, CURRENT_TIMESTAMP) ON CONFLICT (id) DO NOTHING`,
    [userId],
  );
  await connection.query(
    `INSERT INTO ${pgConfig.tables.economy} (guild_id, user_id, balance, bank, data, updated_at)
     VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP)
     ON CONFLICT (guild_id, user_id) DO NOTHING`,
    [guildId, userId, defaults.wallet, defaults.bank, defaults],
  );
  const result = await connection.query(
    `SELECT balance, bank, data FROM ${pgConfig.tables.economy}
     WHERE guild_id = $1 AND user_id = $2
     FOR UPDATE`,
    [guildId, userId],
  );
  if (!result.rows[0]) throw new Error('Could not load your saved inventory.');

  const row = result.rows[0];
  const data = parseJsonObject(row.data, {});
  const raw = Object.keys(data).length
    ? data
    : { wallet: Number(row.balance ?? defaults.wallet), bank: Number(row.bank ?? defaults.bank) };
  return normalizeEconomyData(raw, defaults);
}

async function saveAccount(connection, guildId, userId, account) {
  await connection.query(
    `UPDATE ${pgConfig.tables.economy}
     SET balance = $3, bank = $4, data = $5, updated_at = CURRENT_TIMESTAMP
     WHERE guild_id = $1 AND user_id = $2`,
    [guildId, userId, account.wallet ?? 0, account.bank ?? 0, account],
  );
}

async function saveCase(connection, key, caseRecord) {
  await connection.query(
    `INSERT INTO ${pgConfig.tables.temp_data} (key, value, expires_at)
     VALUES ($1, $2, NULL)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires_at = NULL`,
    [key, caseRecord],
  );
}

export async function getItemCase(client, guildId, parentForumId, threadId) {
  assertPersistentDatabase(client);
  const raw = await client.db.getStrict(getItemCaseKey(guildId, threadId), null);
  return normalizeCaseRecord(raw, guildId, parentForumId, threadId);
}

export async function depositCaseItem(client, {
  guildId,
  parentForumId,
  threadId,
  userId,
  username,
  itemToken,
  amount,
  depositId = randomUUID(),
}) {
  assertPersistentDatabase(client);
  return client.db.withTransaction(async connection => {
    const { key, value } = await lockCase(connection, guildId, threadId);
    let caseRecord = normalizeCaseRecord(value, guildId, parentForumId, threadId);
    if (caseRecord?.deposits.some(entry => entry.id === depositId)) {
      return { status: 'already_recorded', deposit: caseRecord.deposits.find(entry => entry.id === depositId), caseRecord };
    }

    const account = await loadAccountForUpdate(connection, guildId, userId);
    if (!caseRecord) caseRecord = createCaseRecord(guildId, parentForumId, threadId);
    const result = applyCaseDeposit(caseRecord, account, { depositId, itemToken, amount, userId, username });
    await saveAccount(connection, guildId, userId, account);
    await saveCase(connection, key, caseRecord);
    return { ...result, caseRecord };
  });
}

export async function claimCaseDeposit(client, {
  guildId,
  parentForumId,
  threadId,
  depositId,
  userId,
  username,
}) {
  assertPersistentDatabase(client);
  return client.db.withTransaction(async connection => {
    const { key, value } = await lockCase(connection, guildId, threadId);
    const caseRecord = normalizeCaseRecord(value, guildId, parentForumId, threadId);
    if (!caseRecord) return { status: 'case_not_found' };

    const selected = caseRecord.deposits.find(entry => entry.id === depositId);
    if (!selected || !Number.isSafeInteger(selected.remainingQuantity) || selected.remainingQuantity < 1) {
      return { status: 'unavailable', caseRecord };
    }

    const account = await loadAccountForUpdate(connection, guildId, userId);
    const result = applyCaseClaim(caseRecord, account, { depositId, userId, username });
    if (result.status !== 'claimed') return { ...result, caseRecord };
    await saveAccount(connection, guildId, userId, account);
    await saveCase(connection, key, caseRecord);
    return { ...result, caseRecord };
  });
}
