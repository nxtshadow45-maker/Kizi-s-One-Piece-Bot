import { randomUUID } from 'node:crypto';
import { addInventoryCount, removeInventoryCount } from './berryInventory.js';

const placedKey = (guildId, locationId) => 'berry:placed-chests:' + guildId + ':' + locationId;
const CHEST_INVENTORY_PREFIX = 'owned_chest_';
const placedChestReadCache = new Map();
const PLACED_CHEST_CACHE_MS = 2 * 60 * 1000;

export function chestInventoryKey(chestId) {
  return CHEST_INVENTORY_PREFIX + chestId;
}

function inventoryChestName(metadata) {
  return String(metadata?.name || 'Storage Chest').replace(/^Storage Chest:\s*/i, '').trim() || 'Storage Chest';
}

export function ensureOwnedChests(account, ownerId = null) {
  if (!Array.isArray(account.ownedChests)) account.ownedChests = [];
  const chests = account.ownedChests;
  const knownIds = new Set(chests.map(chest => chest?.id).filter(Boolean));

  // Chest identity is also recorded on the inventory item. Rebuild missing
  // chest records from that durable entry so a schema migration cannot strand
  // an otherwise-owned chest.
  for (const [key, quantity] of Object.entries(account.inventory || {})) {
    if (Number(quantity) < 1) continue;
    const metadata = account.inventoryMeta?.[key];
    if (metadata?.kind !== 'chest' && metadata?.source !== 'player_storage') continue;
    const chestId = metadata?.chestId || (key.startsWith(CHEST_INVENTORY_PREFIX)
      ? key.slice(CHEST_INVENTORY_PREFIX.length)
      : '');
    if (!chestId || knownIds.has(chestId)) continue;

    const savedChest = metadata?.chestRecord?.id === chestId ? structuredClone(metadata.chestRecord) : null;
    chests.push(savedChest ? {
      ...savedChest,
      id: chestId,
      ownerId: savedChest.ownerId || ownerId,
      status: 'inventory',
      contents: Array.isArray(savedChest.contents) ? savedChest.contents : [],
      locationId: null,
      messageId: null,
      recoveredFromInventory: true,
    } : {
      id: chestId,
      name: inventoryChestName(metadata),
      ownerId,
      status: 'inventory',
      contents: [],
      createdAt: Date.now(),
      locationId: null,
      messageId: null,
      recoveredFromInventory: true,
    });
    knownIds.add(chestId);
  }

  if (ownerId) {
    for (const chest of chests) {
      if (chest && !chest.ownerId) chest.ownerId = ownerId;
    }
  }
  return chests;
}

export function ownedChestChoiceName(chest) {
  const status = chest.status === 'placed'
    ? 'placed in Forum'
    : storageContentsCount(chest) + '/5 stored';
  const suffix = ' — ' + status + ' (#' + String(chest.id || '').slice(0, 6) + ')';
  return String(chest.name || 'Storage Chest').slice(0, Math.max(1, 100 - suffix.length)) + suffix;
}

export function createOwnedChest(account, name, ownerId = null) {
  const chests = ensureOwnedChests(account, ownerId);
  const chest = {
    id: randomUUID(),
    name: String(name || 'Storage Chest').trim().slice(0, 80) || 'Storage Chest',
    ownerId,
    status: 'inventory',
    contents: [],
    createdAt: Date.now(),
    locationId: null,
    messageId: null,
  };
  chests.push(chest);
  addChestToInventory(account, chest);
  return chest;
}

export function syncChestInventoryRecord(account, chest) {
  const key = chestInventoryKey(chest.id);
  if (Number(account.inventory?.[key] || 0) < 1 || !account.inventoryMeta?.[key]) return false;
  account.inventoryMeta[key].chestRecord = structuredClone(chest);
  return true;
}

export function restorePlacedChest(account, chestData, ownerId) {
  if (!chestData?.id) return null;
  const chests = ensureOwnedChests(account, ownerId);
  const existing = chests.find(chest => chest.id === chestData.id);
  if (existing) return existing;
  const restored = {
    ...structuredClone(chestData),
    ownerId: ownerId || chestData.ownerId || null,
    status: 'placed',
    contents: Array.isArray(chestData.contents) ? chestData.contents : [],
  };
  chests.push(restored);
  return restored;
}

export function addChestToInventory(account, chest) {
  chest.status = 'inventory';
  chest.locationId = null;
  chest.messageId = null;
  addInventoryCount(account, chestInventoryKey(chest.id), 1, 'Storage Chest: ' + chest.name, {
    kind: 'chest',
    source: 'player_storage',
    chestId: chest.id,
  });
  syncChestInventoryRecord(account, chest);
  return chest;
}

export function removeChestFromInventory(account, chest) {
  removeInventoryCount(account, chestInventoryKey(chest.id), 1);
  return chest;
}

export function findOwnedChest(account, selector, ownerId = null) {
  const chests = ensureOwnedChests(account, ownerId);
  const value = String(selector || '').trim();
  if (!value) return null;

  const available = ownerId
    ? chests.filter(chest => chest.ownerId === ownerId)
    : chests;
  const byId = available.find(chest => chest.id === value);
  if (byId) return byId;

  const shortId = value.match(/\(#([a-f0-9]{4,12})\)\s*$/i)?.[1]?.toLowerCase();
  if (shortId) {
    const matches = available.filter(chest => String(chest.id).toLowerCase().startsWith(shortId));
    if (matches.length === 1) return matches[0];
  }

  const displayName = value.replace(/\s+[—–-]\s+(?:placed in Forum|\d+\/5 stored)(?:\s+\(#.*\))?$/i, '').trim().toLowerCase();
  const matches = available.filter(chest => String(chest.name || '').trim().toLowerCase() === displayName);
  return matches.length === 1 ? matches[0] : null;
}

export function storageContentsCount(chest) {
  return (chest?.contents || []).reduce((sum, entry) => sum + Number(entry.quantity || 0), 0);
}

export function storageEntryToken(chestId, key) {
  return 'stored:' + chestId + ':' + key;
}

export async function getPlacedChests(client, guildId, locationId) {
  const key = placedKey(guildId, locationId);
  const data = typeof client.db.getStrict === 'function'
    ? await client.db.getStrict(key, [])
    : await client.db.get(key, []);
  const placed = Array.isArray(data) ? data : [];
  placedChestReadCache.set(key, { data: structuredClone(placed), savedAt: Date.now() });
  return placed;
}

export async function getPlacedChestsForAutocomplete(client, guildId, locationId) {
  try {
    return await getPlacedChests(client, guildId, locationId);
  } catch (error) {
    const cached = placedChestReadCache.get(placedKey(guildId, locationId));
    if (cached && Date.now() - cached.savedAt <= PLACED_CHEST_CACHE_MS) {
      return structuredClone(cached.data);
    }
    return [];
  }
}

export async function savePlacedChests(client, guildId, locationId, chests) {
  if (typeof client.db.isDegraded === 'function' && client.db.isDegraded()) return false;
  const result = await client.db.set(placedKey(guildId, locationId), chests);
  if (result === false) return false;
  placedChestReadCache.set(placedKey(guildId, locationId), {
    data: structuredClone(chests),
    savedAt: Date.now(),
  });
  return true;
}

export function normalizeChestContents(chest) {
  if (!Array.isArray(chest.contents)) chest.contents = [];
  return chest.contents;
}
