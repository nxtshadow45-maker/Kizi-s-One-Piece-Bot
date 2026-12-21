import { createHash, randomUUID } from 'node:crypto';
import { pgConfig } from '../config/database/postgres.js';
import { logger } from '../utils/logger.js';

const boatsKey = (guildId, userId) => 'berry:boats:' + guildId + ':' + userId;

export const CUSTOM_SHIP_PRICE_MIN = 200000000;
export const CUSTOM_SHIP_PRICE_MAX = 2000000000;
export const MAX_TRAVEL_DURATION_MS = 20 * 60 * 1000;
export const FASTEST_ISLAND_TRAVEL_MINUTES = 3;

// Minutes per island trip for each ship class and quality.
export const SHIP_TRAVEL_MINUTES = {
  caravel: { standard: 13, fast: 11, special: 10 },
  brigantine: { standard: 9, fast: 8, special: 6 },
  custom: { standard: 5, fast: 4, special: 3 },
};

// Class and quality data are the single source for catalog prices and travel performance.
export const SHIP_CLASSES = {
  caravel: { label: 'Caravel', basePrice: 10000000 },
  brigantine: { label: 'Brigantine', basePrice: 50000000 },
  custom: { label: 'Advanced / Custom Ship', basePrice: CUSTOM_SHIP_PRICE_MIN },
};

export const SHIP_QUALITIES = {
  standard: { label: 'Standard', priceMultiplier: 1 },
  fast: { label: 'Fast', priceMultiplier: 1.5 },
  damaged: { label: 'Damaged', priceMultiplier: 0.5 },
  special: { label: 'Special Vessel', priceMultiplier: 3 },
};

// Legacy fleets may be objects or arrays, and some older entries lack IDs.
function normalizeBoats(raw, key) {
  if (raw == null) return [];
  if (typeof raw === 'string') raw = JSON.parse(raw);
  if (!raw || typeof raw !== 'object') throw new Error('Saved fleet could not be read.');
  const entries = Object.entries(raw);
  const used = new Set();
  return entries.map(([storedId, boat], index) => {
    if (!boat || typeof boat !== 'object' || Array.isArray(boat)) {
      throw new Error('Saved fleet contains an invalid ship.');
    }
    const fallback = Array.isArray(raw) ? '' : storedId;
    let id = String(boat.id || fallback || '');
    if (!id || id.length > 100 || used.has(id)) {
      id = 'legacy-' + createHash('sha256').update(key + ':' + index).digest('hex').slice(0, 32);
    }
    if (used.has(id)) throw new Error('Saved fleet contains duplicate ship IDs.');
    used.add(id);
    return { ...boat, id };
  });
}

export async function getBoats(client, guildId, userId) {
  const key = boatsKey(guildId, userId);
  try {
    return normalizeBoats(await client.db.getStrict(key, null), key);
  } catch (cause) {
    throw new Error('Fleet storage is temporarily unavailable. Please try again.', { cause });
  }
}

// Every fleet writer uses the same transaction. Never replace a fleet using
// a default returned after a failed read or restore an older snapshot.
export async function updateBoats(client, guildId, userId, operation) {
  const key = boatsKey(guildId, userId);
  return client.db.withTransaction(async connection => {
    await connection.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
    const result = await connection.query(
      'SELECT value FROM ' + pgConfig.tables.temp_data +
      ' WHERE key = $1 AND (expires_at IS NULL OR expires_at > NOW()) FOR UPDATE', [key],
    );
    const boats = normalizeBoats(result.rows[0]?.value, key);
    const value = await operation(boats, connection);
    await connection.query(
      'INSERT INTO ' + pgConfig.tables.temp_data + ' (key, value, expires_at) VALUES ($1, $2, NULL) ' +
      'ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, expires_at = NULL',
      [key, JSON.stringify(boats)],
    );
    return value;
  });
}

// Discord autocomplete must respond within three seconds. A slow read should
// never produce a fabricated fleet or block the interaction until it expires.
export async function boatChoices(interaction, client) {
  if (!interaction.guildId) return [];
  let timer;
  try {
    const boats = await Promise.race([
      getBoats(client, interaction.guildId, interaction.user.id),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Fleet lookup timed out')), 1800);
      }),
    ]);
    const query = String(interaction.options.getFocused(true).value || '').toLowerCase();
    return boats
      .filter(boat => [boat.name, boat.shipClass, boat.quality, formatShip(boat), boat.id]
        .filter(Boolean).join(' ').toLowerCase().includes(query))
      .sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0))
      .slice(0, 25)
      .map(boat => ({ name: formatShip(boat).replaceAll('*', '').slice(0, 100), value: boat.id }));
  } catch (error) {
    logger.warn('Fleet autocomplete unavailable', {
      guildId: interaction.guildId, command: interaction.commandName, error: error.message,
    });
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export function priceBoat(shipClass, quality, customPrice = null) {
  const ship = SHIP_CLASSES[shipClass];
  const condition = SHIP_QUALITIES[quality];
  if (!ship || !condition) throw new Error('Choose a valid ship class and quality.');

  let basePrice = ship.basePrice;
  if (shipClass === 'custom') {
    basePrice = customPrice === null || customPrice === undefined
      ? ship.basePrice
      : Number(customPrice);
    if (
      !Number.isSafeInteger(basePrice)
      || basePrice < CUSTOM_SHIP_PRICE_MIN
      || basePrice > CUSTOM_SHIP_PRICE_MAX
    ) {
      throw new Error('Advanced / Custom ship base price must be from 200,000,000 to 2,000,000,000 Berries.');
    }
  }

  const price = Math.round(basePrice * condition.priceMultiplier);
  if (!Number.isSafeInteger(price) || price < 1) throw new Error('Ship price is invalid or too large.');
  return price;
}

export function getShipTravelDurationMinutes(boat) {
  const shipClass = SHIP_CLASSES[boat?.shipClass] ? boat.shipClass : 'custom';
  const quality = SHIP_QUALITIES[boat?.quality] ? boat.quality : 'standard';
  const standardMinutes = SHIP_TRAVEL_MINUTES[shipClass].standard;

  if (quality === 'damaged') return Math.ceil(standardMinutes * 1.3);
  return SHIP_TRAVEL_MINUTES[shipClass][quality] ?? standardMinutes;
}

export function getShipTravelTimeMultiplier(boat) {
  return getShipTravelDurationMinutes(boat) / FASTEST_ISLAND_TRAVEL_MINUTES;
}

export function getShipSpeedMultiplier(boat) {
  return FASTEST_ISLAND_TRAVEL_MINUTES / getShipTravelDurationMinutes(boat);
}

export function calculateTravelDuration(_baseMinutes, boat) {
  return Math.min(MAX_TRAVEL_DURATION_MS, getShipTravelDurationMinutes(boat) * 60000);
}

export function createBoat({ name, shipClass, quality, price = 0 }) {
  const classLabel = SHIP_CLASSES[shipClass]?.label || SHIP_CLASSES.custom.label;
  const shipName = String(name || '').trim().slice(0, 80) || classLabel;
  return {
    id: randomUUID(),
    name: shipName,
    shipClass,
    quality,
    price,
    createdAt: Date.now(),
  };
}

export function formatShip(boat) {
  const ship = SHIP_CLASSES[boat?.shipClass] || SHIP_CLASSES.custom;
  const quality = SHIP_QUALITIES[boat?.quality] || SHIP_QUALITIES.standard;
  const name = String(boat?.name || '').trim() || ship.label;
  return quality.label + ' ' + ship.label + ' — **' + name + '**';
}
