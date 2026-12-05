import { randomUUID } from 'node:crypto';
import { addInventoryCount, removeInventoryCount } from './berryInventory.js';

const placedKey = (guildId, locationId) => 'berry:placed-chests:' + guildId + ':' + locationId;

export function chestInventoryKey(chestId) {
  return 'owned_chest_' + chestId;
}

export function ensureOwnedChests(account) {
  account.ownedChests ||= [];
  return account.ownedChests;
}

export function createOwnedChest(account, name, ownerId = null) {
  const chests = ensureOwnedChests(account);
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

export function addChestToInventory(account, chest) {
  chest.status = 'inventory';
  chest.locationId = null;
  chest.messageId = null;
  addInventoryCount(account, chestInventoryKey(chest.id), 1, 'Storage Chest: ' + chest.name, {
    kind: 'chest',
    source: 'player_storage',
    chestId: chest.id,
  });
  return chest;
}

export function removeChestFromInventory(account, chest) {
  removeInventoryCount(account, chestInventoryKey(chest.id), 1);
  return chest;
}

export function findOwnedChest(account, id) {
  return ensureOwnedChests(account).find(chest => chest.id === id) || null;
}

export function storageContentsCount(chest) {
  return (chest?.contents || []).reduce((sum, entry) => sum + Number(entry.quantity || 0), 0);
}

export function storageEntryToken(chestId, key) {
  return 'stored:' + chestId + ':' + key;
}

export async function getPlacedChests(client, guildId, locationId) {
  const data = await client.db.get(placedKey(guildId, locationId), []);
  return Array.isArray(data) ? data : [];
}

export async function savePlacedChests(client, guildId, locationId, chests) {
  const result = await client.db.set(placedKey(guildId, locationId), chests);
  return result !== false;
}

export function normalizeChestContents(chest) {
  chest.contents ||= [];
  return chest.contents;
}
