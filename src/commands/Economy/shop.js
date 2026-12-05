import { ChannelType, SlashCommandBuilder } from 'discord.js';
import { adjustBerries, cleanName, loadShops, saveConfig } from '../../services/berryRpg.js';
import { formatCurrency, getEconomyData, setEconomyData } from '../../utils/economy.js';
import { findInventoryEntry, inventoryEntries, inventoryToken, removeInventoryCount } from '../../services/berryInventory.js';

const slug = value => cleanName(value).toLowerCase();

async function getLinkedChannelText(client, shop) {
  const targetId = shop.forumThreadId || shop.forumChannelId;
  if (!targetId) return '';
  const channel = await client.channels.fetch(targetId).catch(() => null);
  if (!channel) return '';

  let text = '';
  if (channel.isThread?.()) {
    const starter = await channel.fetchStarterMessage().catch(() => null);
    text = starter?.content?.trim() || '';
  } else if (channel.type === ChannelType.GuildForum) {
    const active = await channel.threads.fetchActive().catch(() => null);
    const thread = active?.threads?.first();
    const starter = thread ? await thread.fetchStarterMessage().catch(() => null) : null;
    text = starter?.content?.trim() || '';
  } else if (channel.isTextBased?.() && !channel.isDMBased?.()) {
    const messages = await channel.messages.fetch({ limit: 1 }).catch(() => null);
    text = messages?.first()?.content?.trim() || '';
  }
  return text.slice(0, 700);
}

export default {
  data: new SlashCommandBuilder()
    .setName('shop')
    .setDescription('Browse shops, buy items, or sell your inventory.')
    .addStringOption(option => option.setName('action')
      .setDescription('Choose whether to browse, buy, or sell')
      .addChoices({ name: 'Buy from a shop', value: 'buy' }, { name: 'Sell from inventory', value: 'sell' }))
    .addStringOption(option => option.setName('shop').setDescription('Shop to browse or buy from').setAutocomplete(true))
    .addStringOption(option => option.setName('item').setDescription('Shop item to buy or inventory item to sell').setAutocomplete(true))
    .addIntegerOption(option => option.setName('amount').setDescription('How many to sell or buy (defaults to 1)').setMinValue(1).setMaxValue(99)),

  async autocomplete(interaction, client) {
    const shops = await loadShops(client, interaction.guildId);
    const focused = interaction.options.getFocused(true);
    const query = String(focused.value || '').toLowerCase();
    if (focused.name === 'item' && interaction.options.getString('action') === 'sell') {
      const account = await getEconomyData(client, interaction.guildId, interaction.user.id);
      return interaction.respond(inventoryEntries(account)
        .filter(entry => entry.name.toLowerCase().includes(query))
        .slice(0, 25)
        .map(entry => ({
          name: (entry.name + ' × ' + entry.count + ' — ' + (Number.isSafeInteger(entry.metadata.worth) ? formatCurrency(entry.metadata.worth) : 'value not listed')).slice(0, 100),
          value: inventoryToken(entry.key),
        })));
    }
    if (focused.name === 'shop') {
      return interaction.respond(Object.values(shops).filter(shop => shop.enabled !== false)
        .filter(shop => shop.name.toLowerCase().includes(query)).slice(0, 25)
        .map(shop => ({ name: shop.name, value: shop.name })));
    }
    const shopName = interaction.options.getString('shop');
    const shop = Object.values(shops).find(item => item.name.toLowerCase() === String(shopName || '').toLowerCase());
    const items = shop?.items || [];
    return interaction.respond(items.filter(item => item.stock > 0 && item.name.toLowerCase().includes(query)).slice(0, 25)
      .map(item => ({ name: item.name + ' — ' + formatCurrency(item.price) + ' (' + item.stock + ' left)', value: item.name })));
  },

  async execute(interaction, config, client) {
    const action = interaction.options.getString('action') || 'buy';
    const shopName = interaction.options.getString('shop');
    const itemName = interaction.options.getString('item');
    if (action === 'sell') {
      const account = await getEconomyData(client, interaction.guildId, interaction.user.id);
      const selected = findInventoryEntry(account, itemName);
      const amount = interaction.options.getInteger('amount') || 1;
      if (!selected) return interaction.reply({ content: 'Choose an item that is still in your inventory.', ephemeral: true });
      const worth = selected.metadata.worth;
      if (!Number.isSafeInteger(worth) || worth <= 0) {
        return interaction.reply({ content: 'That item has no sell price in its saved catalogue data, so it cannot be sold for Berries.', ephemeral: true });
      }
      if (amount > selected.count) {
        return interaction.reply({ content: 'You only have ' + selected.count + ' × ' + selected.name + '.', ephemeral: true });
      }
      const total = worth * amount;
      if (!Number.isSafeInteger(total) || !Number.isSafeInteger((account.wallet || 0) + total)) {
        return interaction.reply({ content: 'That sale would exceed the safe Berry balance limit.', ephemeral: true });
      }
      if (!removeInventoryCount(account, selected.key, amount)) {
        return interaction.reply({ content: 'That amount is no longer available in your inventory.', ephemeral: true });
      }
      account.wallet = (account.wallet || 0) + total;
      if (!await setEconomyData(client, interaction.guildId, interaction.user.id, account)) {
        return interaction.reply({ content: 'The sale could not be saved. Your item was not sold.', ephemeral: true });
      }
      return interaction.reply({
        content: 'Sold **' + amount + ' × ' + selected.name + '** for **' + formatCurrency(total) + '**. New balance: **' + formatCurrency(account.wallet) + '**.',
        ephemeral: true,
      });
    }

    const shops = await loadShops(client, interaction.guildId);
    if (!shopName) {
      const available = Object.values(shops).filter(shop => shop.enabled !== false);
      const body = available.length
        ? available.map(shop => '• **' + shop.name + '** — ' + shop.items.filter(item => item.stock > 0).length + ' items' + (shop.forumUrl ? ' ([forum post](' + shop.forumUrl + '))' : '')).join('\n')
        : 'No shops are set up yet. A server administrator can use /shopadmin to create one.';
      return interaction.reply({ content: '🏬 **Available shops**\n' + body + '\n\nUse /shop shop:<name> to browse a shop. Add item:<name> to buy it.', ephemeral: true });
    }

    const shopKey = slug(shopName);
    const shop = shops[shopKey] || Object.values(shops).find(value => value.name.toLowerCase() === shopName.toLowerCase());
    if (!shop || shop.enabled === false) return interaction.reply({ content: 'That shop is not available.', ephemeral: true });

    if (!itemName) {
      const items = shop.items.filter(item => item.stock > 0);
      const body = items.length ? items.map(item => '• **' + item.name + '** — ' + formatCurrency(item.price) + ' — ' + item.stock + ' left' + (item.description ? '\n  ' + item.description : '')).join('\n') : 'This shop is sold out.';
      const postText = await getLinkedChannelText(client, shop);
      const linkedText = postText ? '\n\n📜 **Linked channel post**\n' + postText : '';
      return interaction.reply({ content: '🛍️ **' + shop.name + '**\n' + (shop.forumUrl ? shop.forumUrl + '\n' : '') + body + linkedText + '\n\nUse /shop shop:<name> item:<name> to buy.', ephemeral: true });
    }

    const item = shop.items.find(value => value.name.toLowerCase() === itemName.toLowerCase());
    if (!item || item.stock < 1) return interaction.reply({ content: 'That item is sold out or no longer listed.', ephemeral: true });
    const amount = interaction.options.getInteger('amount') || 1;
    if (amount > item.stock) return interaction.reply({ content: 'That shop does not have that many in stock.', ephemeral: true });
    try {
      const balance = await adjustBerries(client, interaction.guildId, interaction.user.id, -(item.price * amount));
      item.stock -= amount;
      if (item.stock === 0) shop.items = shop.items.filter(value => value !== item);
      shops[shopKey] = shop;
      await saveConfig(client, 'shops', interaction.guildId, shops);
      const account = await getEconomyData(client, interaction.guildId, interaction.user.id);
      const inventoryKey = 'shop_' + shopKey + '_' + slug(item.name).replaceAll(' ', '_');
      account.inventory[inventoryKey] = (account.inventory[inventoryKey] || 0) + amount;
      account.inventoryMeta ||= {};
      account.inventoryMeta[inventoryKey] = { name: item.name, source: 'shop', worth: item.price, kind: 'item' };
      await setEconomyData(client, interaction.guildId, interaction.user.id, account);
      return interaction.reply({ content: '✅ You bought **' + amount + ' × ' + item.name + '** for **' + formatCurrency(item.price * amount) + '**. Remaining balance: **' + formatCurrency(balance) + '**.', ephemeral: true });
    } catch (error) {
      return interaction.reply({ content: error.message || 'Purchase failed. Please try again.', ephemeral: true });
    }
  }
};
