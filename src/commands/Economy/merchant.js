import { SlashCommandBuilder } from 'discord.js';
import { adjustBerries, berryLabel, cleanName, loadMerchants, saveConfig } from '../../services/berryRpg.js';
import { formatCurrency, getEconomyData, setEconomyData } from '../../utils/economy.js';

const MERCHANT_OWNER_ID = '1180710788902703114';
const REGULAR_MERCHANT_ROLE_ID = '1579584753063956480';
const BLACK_MARKET_MERCHANT_ROLE_ID = '1579584939500769390';

function hasRole(interaction, roleId) {
  const roles = interaction.member?.roles;
  if (roles?.cache?.has) return roles.cache.has(roleId);
  if (Array.isArray(roles)) return roles.some(role => (typeof role === 'string' ? role : role?.id) === roleId);
  return Array.isArray(interaction.memberRoles) && interaction.memberRoles.includes(roleId);
}

function canUseMerchant(interaction, type) {
  if (interaction.user?.id === MERCHANT_OWNER_ID) return true;
  if (type === 'regular') return hasRole(interaction, REGULAR_MERCHANT_ROLE_ID);
  if (type === 'black_market') return hasRole(interaction, BLACK_MARKET_MERCHANT_ROLE_ID);
  return false;
}

export default {
  data: new SlashCommandBuilder()
    .setName('merchant')
    .setDescription('Browse a merchant or buy a listed item.')
    .addStringOption(option => option.setName('type').setDescription('Merchant to visit').setRequired(true)
      .addChoices({ name: 'Regular Merchant', value: 'regular' }, { name: 'Black Market Merchant', value: 'black_market' }))
    .addStringOption(option => option.setName('item').setDescription('Item to buy (leave blank to browse)').setAutocomplete(true)),

  async autocomplete(interaction, client) {
    const type = interaction.options.getString('type');
    if (!canUseMerchant(interaction, type)) return interaction.respond([]);
    const merchants = await loadMerchants(client, interaction.guildId);
    const query = String(interaction.options.getFocused() || '').toLowerCase();
    return interaction.respond((merchants[type] || []).filter(item => item.stock > 0 && item.name.toLowerCase().includes(query)).slice(0, 25)
      .map(item => ({ name: item.name + ' — ' + formatCurrency(item.price) + ' (' + item.stock + ' left)', value: item.name })));
  },

  async execute(interaction, config, client) {
    const type = interaction.options.getString('type');
    if (!canUseMerchant(interaction, type)) {
      return interaction.reply({
        content: type === 'black_market'
          ? 'You need the Black Market Merchant role to use this merchant.'
          : 'You need the Merchant role to use this merchant.',
        ephemeral: true,
      });
    }
    const merchants = await loadMerchants(client, interaction.guildId);
    const list = merchants[type] || [];
    const itemName = interaction.options.getString('item');
    const title = type === 'black_market' ? '🕶️ Black Market Merchant' : '🧳 Regular Merchant';
    if (!itemName) {
      const items = list.filter(item => item.stock > 0);
      const text = items.length ? items.map(item => '• **' + item.name + '** — ' + formatCurrency(item.price) + ' — ' + item.stock + ' left' + (item.description ? '\n  ' + item.description : '')).join('\n') : 'This merchant has no stock right now.';
      return interaction.reply({ content: title + '\n' + text + '\n\nUse /merchant type:' + type + ' item:<name> to buy.', ephemeral: true });
    }

    const item = list.find(value => value.name.toLowerCase() === itemName.toLowerCase());
    if (!item || item.stock < 1) return interaction.reply({ content: 'That item is sold out or no longer listed.', ephemeral: true });
    try {
      const balance = await adjustBerries(client, interaction.guildId, interaction.user.id, -item.price);
      item.stock -= 1;
      merchants[type] = list.filter(value => value !== item || item.stock > 0);
      await saveConfig(client, 'merchants', interaction.guildId, merchants);
      const account = await getEconomyData(client, interaction.guildId, interaction.user.id);
      const key = 'merchant_' + type + '_' + cleanName(item.name).toLowerCase().replaceAll(' ', '_');
      account.inventory[key] = (account.inventory[key] || 0) + 1;
      account.inventoryMeta ||= {};
      account.inventoryMeta[key] = { name: item.name, source: 'merchant' };
      await setEconomyData(client, interaction.guildId, interaction.user.id, account);
      return interaction.reply({ content: '✅ Bought **' + item.name + '** for **' + formatCurrency(item.price) + '**. You have **' + balance.toLocaleString() + ' Berries** left.', ephemeral: true });
    } catch (error) {
      return interaction.reply({ content: error.message || 'Purchase failed. Please try again.', ephemeral: true });
    }
  }
};
