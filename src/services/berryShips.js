import { randomUUID } from 'node:crypto';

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

export async function getBoats(client, guildId, userId) {
  const boats = await client.db.get(boatsKey(guildId, userId), []);
  if (Array.isArray(boats)) return boats.filter(boat => boat && typeof boat === 'object');
  if (boats && typeof boats === 'object') {
    return Object.entries(boats)
      .filter(([, boat]) => boat && typeof boat === 'object')
      .map(([storedId, boat]) => ({ ...boat, id: String(boat.id || storedId) }));
  }
  return [];
}

export async function saveBoats(client, guildId, userId, boats) {
  const saved = await client.db.set(boatsKey(guildId, userId), boats);
  if (saved !== true) throw new Error('Could not persist the member’s ship fleet.');
  return boats;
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
