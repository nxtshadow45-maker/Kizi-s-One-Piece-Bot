import { randomUUID } from 'node:crypto';
import {
  CHEST_PROFILES,
  DEVIL_FRUIT_DROP_CHANCES,
  FLEXIBLE_RARITY_WEIGHTS,
  GUARANTEED_MATCHING_RARITY_PERCENT,
  LOOT_CATALOGUE,
  SECRET_LOOT_DROP_CHANCES,
  WEAPON_GRADE_CHANCES,
  WEAPON_TYPES,
} from './lootCatalogue.js';

function randomInt(min, max, random) {
  return min + Math.floor(random() * (max - min + 1));
}

function normalizedRandom(random) {
  const value = Number(random());
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(0.999999999999, value));
}

function availablePool(rarity, usedNames = new Set()) {
  return LOOT_CATALOGUE.filter(item =>
    item.rarity === rarity
    && item.kind !== 'devil_fruit'
    && !item.staffApprovalRequired
    && !usedNames.has(item.name.toLowerCase()),
  );
}

function weightedRarity(weights, usedNames, random) {
  const candidates = Object.entries(weights)
    .filter(([rarity, weight]) => weight > 0 && availablePool(rarity, usedNames).length > 0);
  const totalWeight = candidates.reduce((sum, [, weight]) => sum + weight, 0);
  if (!totalWeight) return null;

  let roll = normalizedRandom(random) * totalWeight;
  for (const [rarity, weight] of candidates) {
    roll -= weight;
    if (roll < 0) return rarity;
  }
  return candidates[candidates.length - 1][0];
}

function pick(pool, random) {
  if (!pool.length) return null;
  return pool[Math.floor(normalizedRandom(random) * pool.length)];
}

export function rollWeaponGrade(random) {
  const roll = normalizedRandom(random) * 100;
  let cumulative = 0;
  for (const [grade, chance] of Object.entries(WEAPON_GRADE_CHANCES)) {
    cumulative += chance;
    if (roll < cumulative) return grade;
  }
  return null;
}

const weaponRarity = Object.freeze({
  ungraded: 'common',
  grade: 'uncommon',
  skillful_grade: 'rare',
  great_grade: 'epic',
  supreme_grade: 'legendary',
  god_supreme_grade: 'legendary',
});

const weaponGradeLabel = Object.freeze({
  ungraded: 'Ungraded',
  grade: 'Grade',
  skillful_grade: 'Skillful Grade',
  great_grade: 'Great Grade',
  supreme_grade: 'Supreme Grade',
  god_supreme_grade: 'God Supreme Grade',
});

function rollWeaponReward(items, random) {
  const grade = rollWeaponGrade(random);
  if (!grade) return null;

  const rarity = weaponRarity[grade];
  const matchingSlots = items
    .map((item, index) => item.rarity === rarity ? index : -1)
    .filter(index => index >= 0);
  // Generated weapons replace a same-rarity item slot so the chest item limits and
  // the 70% matching-rarity rule remain intact.
  if (!matchingSlots.length) return null;

  const type = pick(WEAPON_TYPES, random);
  const gradeLabel = weaponGradeLabel[grade];
  const weapon = {
    id: 'generated-weapon:' + randomUUID(),
    name: gradeLabel + ' ' + type,
    category: 'Generated Weapon — ' + gradeLabel + ' ' + type,
    rarity,
    kind: 'weapon',
    value: null,
    valueText: 'No Beli value was supplied for generated weapons',
    staffApprovalRequired: grade === 'god_supreme_grade',
    generated: true,
    weaponGrade: grade,
  };

  const replaceIndex = matchingSlots[Math.floor(normalizedRandom(random) * matchingSlots.length)];
  items[replaceIndex] = weapon;
  return weapon;
}

export function rollDevilFruit(random) {
  const roll = normalizedRandom(random) * 100;
  let cumulative = 0;
  for (const [fruitClass, chance] of Object.entries(DEVIL_FRUIT_DROP_CHANCES)) {
    cumulative += chance;
    if (roll >= cumulative) continue;

    const pool = LOOT_CATALOGUE.filter(item =>
      item.rarity === 'devil_fruit'
      && item.fruitClass === fruitClass,
    );
    // The supplied Basic Zoan pool is empty. A hit there is skipped rather than
    // inventing a fruit or borrowing an entry from a different classification.
    return pick(pool, random);
  }
  return null;
}

export function rollSecretRewards(random = Math.random) {
  let roll = normalizedRandom(random) * 100;
  for (const item of LOOT_CATALOGUE) {
    const chance = item.rarity === 'secret' ? SECRET_LOOT_DROP_CHANCES[item.name] || 0 : 0;
    if (chance <= 0) continue;
    roll -= chance;
    if (roll < 0) return [{ ...item, id: 'secret-reward:' + randomUUID() }];
  }
  return [];
}

export function generateTreasureChest({ rarity, random = Math.random }) {
  const profile = CHEST_PROFILES[rarity];
  if (!profile) throw new Error('Choose Common, Uncommon, Rare, Epic, or Legendary.');
  if (!availablePool(rarity).length) {
    throw new Error('The ' + profile.label + ' catalogue has no eligible items.');
  }

  const itemCount = randomInt(profile.minItems, profile.maxItems, random);
  const usedNames = new Set();
  const items = [];

  for (let slot = 0; slot < itemCount; slot += 1) {
    const guaranteedMatch = normalizedRandom(random) * 100 < GUARANTEED_MATCHING_RARITY_PERCENT;
    let selectedRarity = guaranteedMatch
      ? rarity
      : weightedRarity(profile.flexibleWeights || FLEXIBLE_RARITY_WEIGHTS, usedNames, random);

    let pool = availablePool(selectedRarity, usedNames);
    if (!pool.length) {
      selectedRarity = weightedRarity(profile.flexibleWeights || FLEXIBLE_RARITY_WEIGHTS, usedNames, random);
      pool = availablePool(selectedRarity, usedNames);
    }
    if (!pool.length) {
      throw new Error('There are not enough unique catalogue items to fill this chest.');
    }

    const selected = pick(pool, random);
    const item = { ...selected, id: 'chest-item:' + randomUUID() };
    items.push(item);
    usedNames.add(item.name.toLowerCase());
  }

  const generatedWeapon = rollWeaponReward(items, random);
  const devilFruit = rollDevilFruit(random);
  const secretRewards = rollSecretRewards(random);
  const totalBeli = items.reduce((sum, item) => sum + (Number.isSafeInteger(item.value) ? item.value : 0), 0)
    + (Number.isSafeInteger(devilFruit?.value) ? devilFruit.value : 0)
    + secretRewards.reduce((sum, item) => sum + (Number.isSafeInteger(item.value) ? item.value : 0), 0);
  const unpricedCount = items.filter(item => !Number.isSafeInteger(item.value)).length
    + (devilFruit && !Number.isSafeInteger(devilFruit.value) ? 1 : 0)
    + secretRewards.filter(item => !Number.isSafeInteger(item.value)).length;

  return {
    rarity,
    label: profile.label,
    color: profile.color,
    itemCount,
    items,
    generatedWeapon,
    devilFruit,
    secretRewards,
    totalBeli,
    unpricedCount,
  };
}

export function formatBeli(amount) {
  return Number(amount || 0).toLocaleString('en-US') + ' Beli';
}
