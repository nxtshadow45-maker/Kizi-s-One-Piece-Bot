import { getEconomyData, setEconomyData } from '../utils/economy.js';

const key = (kind, guildId) => 'berry:' + kind + ':' + guildId;
const defaultLoot = () => ({ locations: {}, tables: { common: [], rare: [], epic: [] }, posts: {} });
const defaultJourneyConfig = () => ({ islands: ['Foosha Village', 'Alabasta', 'Water 7', 'Dressrosa', 'Wano'], durationMinutes: 3, manualChannelId: null });

export async function loadConfig(client, kind, guildId, fallback = {}) {
  const value = await client.db.get(key(kind, guildId), fallback);
  return value && typeof value === 'object' ? value : fallback;
}

export async function saveConfig(client, kind, guildId, value) {
  await client.db.set(key(kind, guildId), value);
  return value;
}

export async function adjustBerries(client, guildId, userId, delta) {
  if (!Number.isSafeInteger(delta) || delta === 0) throw new Error('Berry amount must be a non-zero whole number.');
  const account = await getEconomyData(client, guildId, userId);
  const next = account.wallet + delta;
  if (!Number.isSafeInteger(next) || next < 0) throw new Error('Not enough berries for this purchase.');
  account.wallet = next;
  if (!await setEconomyData(client, guildId, userId, account)) {
    throw new Error('Could not save the Berry balance. No purchase was completed.');
  }
  return next;
}

export async function loadShops(client, guildId) {
  return loadConfig(client, 'shops', guildId, {});
}

export async function loadMerchants(client, guildId) {
  return loadConfig(client, 'merchants', guildId, { regular: [], black_market: [] });
}

export async function loadLoot(client, guildId) {
  const saved = await loadConfig(client, 'loot', guildId, defaultLoot());
  return { ...defaultLoot(), ...saved, tables: { ...defaultLoot().tables, ...(saved.tables || {}) } };
}

export async function loadJourneyConfig(client, guildId) {
  const saved = await loadConfig(client, 'journey-config', guildId, defaultJourneyConfig());
  const config = { ...defaultJourneyConfig(), ...saved };
  config.durationMinutes = Math.min(3, Math.max(1, Number(config.durationMinutes) || 3));
  return config;
}

export const RESTRICTED_OWNER_ID = '1180710788902703114';

export function isConfiguredOwner(interaction) {
  return interaction.user?.id === RESTRICTED_OWNER_ID;
}

const ADMIN_ROLE_ID = '1569144564135235704';

export function isStaff(interaction) {
  const roles = interaction.member?.roles;
  if (roles?.cache?.has) return roles.cache.has(ADMIN_ROLE_ID);
  if (Array.isArray(roles)) return roles.includes(ADMIN_ROLE_ID);
  return Array.isArray(interaction.memberRoles) && interaction.memberRoles.includes(ADMIN_ROLE_ID);
}

export function cleanName(value) {
  return String(value || '').trim().slice(0, 80);
}

export function berryLabel(amount) {
  return amount === 1 ? 'Berry' : 'Berries';
}

export { defaultLoot, defaultJourneyConfig, key };
