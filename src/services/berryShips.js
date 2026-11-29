import { randomUUID } from 'node:crypto';

const boatsKey = (guildId, userId) => 'berry:boats:' + guildId + ':' + userId;

export const CUSTOM_SHIP_PRICE_MIN = 200000000;
export const CUSTOM_SHIP_PRICE_MAX = 2000000000;
export const MAX_TRAVEL_DURATION_MS = 240000;

// Class and quality data are the single source for catalog prices and travel performance.
export const SHIP_CLASSES = {
  caravel: { label: 'Caravel', basePrice: 10000000, classSpeed: 1, travelTimeMultiplier: 1 },
  brigantine: { label: 'Brigantine', basePrice: 50000000, classSpeed: 0.9, travelTimeMultiplier: 0.9 },
  custom: { label: 'Advanced / Custom Ship', basePrice: CUSTOM_SHIP_PRICE_MIN, classSpeed: 0.8, travelTimeMultiplier: 0.8 },
};

export const SHIP_QUALITIES = {
  standard: { label: 'Standard', travelSpeed: 1, travelTimeMultiplier: 1, priceMultiplier: 1 },
  fast: { label: 'Fast', travelSpeed: 0.75, travelTimeMultiplier: 0.72, priceMultiplier: 1.5 },
  damaged: { label: 'Damaged', travelSpeed: 1.25, travelTimeMultiplier: 1.3, priceMultiplier: 0.5 },
  special: { label: 'Special Vessel', travelSpeed: 0.5, travelTimeMultiplier: 0.5, priceMultiplier: 3 },
};

export async function getBoats(client, guildId, userId) {
  const boats = await client.db.get(boatsKey(guildId, userId), []);
  return Array.isArray(boats) ? boats : [];
}

export async function saveBoats(client, guildId, userId, boats) {
  await client.db.set(boatsKey(guildId, userId), boats);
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

export function getShipTravelTimeMultiplier(boat) {
  const ship = SHIP_CLASSES[boat?.shipClass] || SHIP_CLASSES.caravel;
  const quality = SHIP_QUALITIES[boat?.quality] || SHIP_QUALITIES.standard;
  return ship.travelTimeMultiplier * quality.travelTimeMultiplier;
}

export function getShipSpeedMultiplier(boat) {
  return 1 / getShipTravelTimeMultiplier(boat);
}

export function calculateTravelDuration(baseMinutes, boat) {
  const requestedMinutes = Number(baseMinutes);
  const safeMinutes = Number.isFinite(requestedMinutes) ? requestedMinutes : 3;
  const baseMs = Math.min(180000, Math.max(60000, Math.round(safeMinutes * 60000)));
  const timeMultiplier = getShipTravelTimeMultiplier(boat);
  return Math.max(15000, Math.min(MAX_TRAVEL_DURATION_MS, Math.round(baseMs * timeMultiplier)));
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
