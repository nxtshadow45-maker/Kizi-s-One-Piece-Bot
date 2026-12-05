import { randomUUID } from 'node:crypto';
import { MINING_MINERALS, MINING_RARITY_WEIGHTS, PICKORE_RARITY_WEIGHTS } from './miningCatalogue.js';

const depositKey = (guildId, locationId) => 'berry:mining-deposits:' + guildId + ':' + locationId;
const normalized = value => Math.max(0, Math.min(0.999999999, Number(value()) || 0));

function chooseWeighted(weights, random) {
  const entries = Object.entries(weights).filter(([, weight]) => weight > 0);
  const total = entries.reduce((sum, [, weight]) => sum + weight, 0);
  let roll = normalized(random) * total;
  for (const [key, weight] of entries) {
    roll -= weight;
    if (roll < 0) return key;
  }
  return entries.at(-1)?.[0] || null;
}

export function rollMineral(random = Math.random, weights = MINING_RARITY_WEIGHTS) {
  const rarity = chooseWeighted(weights, random);
  let pool = MINING_MINERALS.filter(entry => entry.rarity === rarity);
  if (!pool.length) pool = MINING_MINERALS.filter(entry => entry.value !== null);
  if (!pool.length) throw new Error('The mining catalogue has no eligible minerals.');
  return { ...pool[Math.floor(normalized(random) * pool.length)], id: 'mined:' + randomUUID() };
}

export function rollPickOre(action, random = Math.random) {
  const weights = PICKORE_RARITY_WEIGHTS[action];
  if (!weights) throw new Error('Choose a valid ore generation action.');
  return rollMineral(random, weights);
}

export function findMineral(nameOrId) {
  const normalizedName = String(nameOrId || '').trim().toLowerCase();
  return MINING_MINERALS.find(entry => entry.id === normalizedName || entry.name.toLowerCase() === normalizedName) || null;
}

export async function getMiningDeposits(client, guildId, locationId) {
  const deposits = await client.db.get(depositKey(guildId, locationId), []);
  return Array.isArray(deposits) ? deposits : [];
}

export async function saveMiningDeposits(client, guildId, locationId, deposits) {
  const result = await client.db.set(depositKey(guildId, locationId), deposits);
  return result !== false;
}
