import { pgConfig } from '../config/database/postgres.js';
import { BotConfig } from '../config/bot.js';
import { DEFAULT_ECONOMY_DATA } from '../utils/constants.js';
import { normalizeEconomyData } from '../utils/schemas.js';

function parseObject(value, fallback) {
  if (value == null) return fallback;
  if (typeof value === 'string') value = JSON.parse(value);
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Saved loot data could not be read.');
  }
  return value;
}

function normalizeLoot(value) {
  const loot = parseObject(value, {});
  return { ...loot, posts: loot.posts || {}, tables: { common: [], rare: [], epic: [], ...(loot.tables || {}) } };
}

export async function readLoot(client, guildId) {
  const raw = await client.db.getStrict('berry:loot:' + guildId, null);
  return normalizeLoot(raw);
}

// All writers of the shared loot document use the same transaction.
export async function updateLoot(client, guildId, operation) {
  const key = 'berry:loot:' + guildId;
  return client.db.withTransaction(async connection => {
    await connection.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
    const result = await connection.query(
      'SELECT value FROM ' + pgConfig.tables.temp_data + ' WHERE key = $1 AND (expires_at IS NULL OR expires_at > NOW()) FOR UPDATE',
      [key],
    );
    const loot = normalizeLoot(result.rows[0]?.value);
    const outcome = await operation(loot, connection);
    if (outcome?.changed) {
      await connection.query(
        'INSERT INTO ' + pgConfig.tables.temp_data + ' (key, value, expires_at) VALUES ($1, $2, NULL) ' +
        'ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires_at = NULL',
        [key, loot],
      );
    }
    return outcome?.value;
  });
}

export function ensureChestNumbers(post, threadId) {
  if (!Array.isArray(post.chests)) post.chests = [];
  const used = new Set();
  let next = Math.max(1, Number.isSafeInteger(post.nextChestNumber) ? post.nextChestNumber : 1);
  for (const chest of post.chests) {
    if (Number.isSafeInteger(chest.number) && chest.number > 0) next = Math.max(next, chest.number + 1);
  }
  for (const [index, chest] of post.chests.entries()) {
    if (!chest.id) chest.id = 'legacy-chest:' + threadId + ':' + (index + 1);
    if (!Number.isSafeInteger(chest.number) || chest.number < 1 || used.has(chest.number)) {
      const candidate = index + 1;
      chest.number = used.has(candidate) || post.chests.some(other => other !== chest && other.number === candidate)
        ? next++ : candidate;
    }
    used.add(chest.number);
    if (!Array.isArray(chest.items)) chest.items = [];
    for (const [itemIndex, item] of chest.items.entries()) {
      if (!item.id) item.id = 'legacy-item:' + chest.number + ':' + (itemIndex + 1);
    }
    next = Math.max(next, chest.number + 1);
  }
  post.nextChestNumber = next;
  return post;
}

export function allocateChest(post, threadId, chest) {
  ensureChestNumbers(post, threadId);
  const number = post.nextChestNumber++;
  const numbered = { ...chest, number };
  post.chests.push(numbered);
  return numbered;
}

export async function loadLootAccount(connection, guildId, userId) {
  const defaults = {
    ...DEFAULT_ECONOMY_DATA,
    wallet: BotConfig.economy?.startingBalance ?? DEFAULT_ECONOMY_DATA.wallet,
  };
  await connection.query(
    'INSERT INTO ' + pgConfig.tables.guilds + ' (id, created_at) VALUES ($1, CURRENT_TIMESTAMP) ON CONFLICT (id) DO NOTHING',
    [guildId],
  );
  await connection.query(
    'INSERT INTO ' + pgConfig.tables.users + ' (id, created_at) VALUES ($1, CURRENT_TIMESTAMP) ON CONFLICT (id) DO NOTHING',
    [userId],
  );
  await connection.query(
    'INSERT INTO ' + pgConfig.tables.economy + ' (guild_id, user_id, balance, bank, data, updated_at) ' +
    'VALUES ($1, $2, $3, $4, $5, CURRENT_TIMESTAMP) ON CONFLICT (guild_id, user_id) DO NOTHING',
    [guildId, userId, defaults.wallet, defaults.bank, defaults],
  );
  const result = await connection.query(
    'SELECT balance, bank, data FROM ' + pgConfig.tables.economy + ' WHERE guild_id = $1 AND user_id = $2 FOR UPDATE',
    [guildId, userId],
  );
  if (!result.rows[0]) throw new Error('Could not load your saved inventory.');
  const row = result.rows[0];
  const data = parseObject(row.data, {});
  const raw = Object.keys(data).length ? data : {
    wallet: Number(row.balance ?? defaults.wallet),
    bank: Number(row.bank ?? defaults.bank),
  };
  return normalizeEconomyData(raw, defaults);
}

export async function saveLootAccount(connection, guildId, userId, account) {
  await connection.query(
    'UPDATE ' + pgConfig.tables.economy +
    ' SET balance = $3, bank = $4, data = $5, updated_at = CURRENT_TIMESTAMP WHERE guild_id = $1 AND user_id = $2',
    [guildId, userId, account.wallet ?? 0, account.bank ?? 0, account],
  );
}
