import { randomUUID } from 'node:crypto';
import { ChannelType, SlashCommandBuilder } from 'discord.js';
import { cleanName, loadShops } from '../../services/berryRpg.js';
import { formatCurrency, getEconomyData, setEconomyData } from '../../utils/economy.js';
import { findInventoryEntry, inventoryEntries, inventoryToken, removeInventoryCount } from '../../services/berryInventory.js';

const slug = value => cleanName(value).toLowerCase();

const ITEM_OPTIONS = [
  ['item', 'amount'],
  ['item2', 'amount2'],
  ['item3', 'amount3'],
  ['item4', 'amount4'],
  ['item5', 'amount5'],
];
const activeShopPurchases = new Set();

async function acquireShopPurchaseLock(client, guildId) {
  const localKey = String(guildId);
  if (activeShopPurchases.has(localKey)) return null;
  activeShopPurchases.add(localKey);

  const databaseKey = 'cache:shop:purchase:' + guildId;
  const token = randomUUID();
  try {
    if (await client.db.setIfAbsent(databaseKey, token, 120) !== true) {
      activeShopPurchases.delete(localKey);
      return null;
    }
    return { localKey, databaseKey, token };
  } catch {
    activeShopPurchases.delete(localKey);
    return null;
  }
}

async function releaseShopPurchaseLock(client, lock) {
  try {
    if (await client.db.get(lock.databaseKey) === lock.token) {
      await client.db.delete(lock.databaseKey);
    }
  } finally {
    activeShopPurchases.delete(lock.localKey);
  }
}

function getSelectedItems(interaction) {
  const selected = [];
  let quantityWithoutItem = false;
  for (const [itemOption, amountOption] of ITEM_OPTIONS) {
    const name = interaction.options.getString(itemOption);
    const amount = interaction.options.getInteger(amountOption);
    if (!name) {
      if (amount !== null) quantityWithoutItem = true;
      continue;
    }
    selected.push({ name, amount: amount || 1, itemOption });
  }
  return { selected, quantityWithoutItem };
}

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
    .addStringOption(option => option.setName('item').setDescription('First shop item to buy, or inventory item to sell').setAutocomplete(true))
    .addIntegerOption(option => option.setName('amount').setDescription('Quantity of the first item (defaults to 1)').setMinValue(1).setMaxValue(99))
    .addStringOption(option => option.setName('item2').setDescription('Second shop item to buy').setAutocomplete(true))
    .addIntegerOption(option => option.setName('amount2').setDescription('Quantity of the second item (defaults to 1)').setMinValue(1).setMaxValue(99))
    .addStringOption(option => option.setName('item3').setDescription('Third shop item to buy').setAutocomplete(true))
    .addIntegerOption(option => option.setName('amount3').setDescription('Quantity of the third item (defaults to 1)').setMinValue(1).setMaxValue(99))
    .addStringOption(option => option.setName('item4').setDescription('Fourth shop item to buy').setAutocomplete(true))
    .addIntegerOption(option => option.setName('amount4').setDescription('Quantity of the fourth item (defaults to 1)').setMinValue(1).setMaxValue(99))
    .addStringOption(option => option.setName('item5').setDescription('Fifth shop item to buy').setAutocomplete(true))
    .addIntegerOption(option => option.setName('amount5').setDescription('Quantity of the fifth item (defaults to 1)').setMinValue(1).setMaxValue(99)),

  async autocomplete(interaction, client) {
    const shops = await loadShops(client, interaction.guildId);
    const focused = interaction.options.getFocused(true);
    const query = String(focused.value || '').toLowerCase();
    if (focused.name.startsWith('item') && interaction.options.getString('action') === 'sell') {
      if (focused.name !== 'item') return interaction.respond([]);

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
    const { selected: selectedItems, quantityWithoutItem } = getSelectedItems(interaction);
    const itemName = selectedItems.find(item => item.itemOption === 'item')?.name || null;
    if (quantityWithoutItem) {
      return interaction.reply({ content: 'Choose an item for every quantity option you fill in.', ephemeral: true });
    }
    if (action === 'sell' && selectedItems.some(item => item.itemOption !== 'item')) {
      return interaction.reply({ content: 'Sell one inventory item type at a time. Extra item options are only for purchases.', ephemeral: true });
    }
    if (action === 'sell') {
      const account = await getEconomyData(client, interaction.guildId, interaction.user.id);
      const selected = findInventoryEntry(account, itemName);
      const amount = selectedItems.find(item => item.itemOption === 'item')?.amount || 1;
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
      return interaction.reply({ content: '🏬 **Available shops**\n' + body + '\n\nUse /shop shop:<name> to browse. Add item, item2, and more to buy several items together.', ephemeral: true });
    }

    const shopKey = slug(shopName);
    const shop = shops[shopKey] || Object.values(shops).find(value => value.name.toLowerCase() === shopName.toLowerCase());
    if (!shop || shop.enabled === false) return interaction.reply({ content: 'That shop is not available.', ephemeral: true });

    if (selectedItems.length === 0) {
      const items = shop.items.filter(item => item.stock > 0);
      const body = items.length ? items.map(item => '• **' + item.name + '** — ' + formatCurrency(item.price) + ' — ' + item.stock + ' left' + (item.description ? '\n  ' + item.description : '')).join('\n') : 'This shop is sold out.';
      const postText = await getLinkedChannelText(client, shop);
      const linkedText = postText ? '\n\n📜 **Linked channel post**\n' + postText : '';
      return interaction.reply({ content: '🛍️ **' + shop.name + '**\n' + (shop.forumUrl ? shop.forumUrl + '\n' : '') + body + linkedText + '\n\nUse /shop with item, item2, and more to buy up to five items in one purchase.', ephemeral: true });
    }

    const lock = await acquireShopPurchaseLock(client, interaction.guildId);
    if (!lock) {
      return interaction.reply({ content: 'The shop is processing another purchase. Please try again in a moment.', ephemeral: true });
    }

    try {
      const currentShops = await loadShops(client, interaction.guildId);
      const shopEntry = Object.entries(currentShops).find(([key, value]) =>
        key === shopKey || value.name.toLowerCase() === shopName.toLowerCase()
      );
      if (!shopEntry || shopEntry[1].enabled === false) {
        return interaction.reply({ content: 'That shop is no longer available.', ephemeral: true });
      }

      const [currentShopKey, currentShop] = shopEntry;
      const requestedByName = new Map();
      const unavailableItems = new Map();
      for (const selection of selectedItems) {
        const item = currentShop.items.find(value => value.name.toLowerCase() === selection.name.toLowerCase());
        const selectionKey = selection.name.trim().toLowerCase();
        if (!item) {
          const existing = unavailableItems.get(selectionKey) || {
            name: selection.name,
            requested: 0,
            available: null,
            missing: true,
          };
          existing.requested += selection.amount;
          unavailableItems.set(selectionKey, existing);
          continue;
        }
        const availableStock = Number(item.stock);
        if (!Number.isSafeInteger(availableStock) || availableStock < 1) {
          const existing = unavailableItems.get(selectionKey) || {
            name: item.name,
            requested: 0,
            available: Number.isSafeInteger(availableStock) ? Math.max(0, availableStock) : null,
            missing: false,
          };
          existing.requested += selection.amount;
          unavailableItems.set(selectionKey, existing);
          continue;
        }
        const key = item.name.toLowerCase();
        const existing = requestedByName.get(key);
        const quantity = (existing?.quantity || 0) + selection.amount;
        requestedByName.set(key, {
          name: item.name,
          quantity,
          unitPrice: Number(item.price),
          stock: availableStock,
        });
      }

      for (const line of requestedByName.values()) {
        if (line.quantity > line.stock) {
          unavailableItems.set(line.name.toLowerCase(), {
            name: line.name,
            requested: line.quantity,
            available: line.stock,
            missing: false,
          });
        }
      }

      const unavailableDetails = [...unavailableItems.values()].map(item => item.missing
        ? '• **' + item.name + '** — not listed in this shop (requested ' + item.requested + ')'
        : item.available === null
          ? '• **' + item.name + '** — stock could not be verified (requested ' + item.requested + ')'
          : '• **' + item.name + '** — requested ' + item.requested + ', only ' + item.available + ' in stock'
      );
      const purchaseLines = [...requestedByName.values()]
        .filter(item => item.quantity <= item.stock);

      if (purchaseLines.length === 0) {
        return interaction.reply({
          content: 'No items were available to buy, so nothing was charged.\\n'
            + unavailableDetails.join('\\n')
            + '\\nCheck the shop name and available stock, then try again.',
          ephemeral: true,
        });
      }

      let total = 0;
      for (const line of purchaseLines) {
        if (!Number.isSafeInteger(line.unitPrice) || line.unitPrice < 0) {
          return interaction.reply({ content: 'A shop item has an invalid price. No purchase was made.', ephemeral: true });
        }
        const lineTotal = line.unitPrice * line.quantity;
        if (!Number.isSafeInteger(lineTotal) || !Number.isSafeInteger(total + lineTotal)) {
          return interaction.reply({ content: 'That combined purchase is too large to process safely.', ephemeral: true });
        }
        total += lineTotal;
      }

      const account = await getEconomyData(client, interaction.guildId, interaction.user.id);
      const wallet = Number(account.wallet || 0);
      if (!Number.isSafeInteger(wallet) || wallet < total) {
        return interaction.reply({
          content: 'You need **' + formatCurrency(total) + '** for these items, but your wallet has **'
            + formatCurrency(Number.isSafeInteger(wallet) && wallet >= 0 ? wallet : 0) + '**. No items were bought.',
          ephemeral: true,
        });
      }

      const shopsBefore = structuredClone(currentShops);
      const shopsAfter = structuredClone(currentShops);
      const shopAfter = shopsAfter[currentShopKey];
      const accountAfter = structuredClone(account);
      accountAfter.wallet = wallet - total;
      accountAfter.inventory ||= {};
      accountAfter.inventoryMeta ||= {};

      for (const line of purchaseLines) {
        const product = shopAfter.items.find(value => value.name.toLowerCase() === line.name.toLowerCase());
        if (!product || product.stock < line.quantity) {
          return interaction.reply({ content: 'The stock changed before the purchase completed. No items were bought.', ephemeral: true });
        }
        const inventoryKey = 'shop_' + slug(currentShopKey) + '_' + slug(line.name).replaceAll(' ', '_');
        const currentCount = Number(accountAfter.inventory[inventoryKey] || 0);
        if (!Number.isSafeInteger(currentCount) || !Number.isSafeInteger(currentCount + line.quantity)) {
          return interaction.reply({ content: 'Your inventory count is too large to update safely. No items were bought.', ephemeral: true });
        }
        accountAfter.inventory[inventoryKey] = currentCount + line.quantity;
        accountAfter.inventoryMeta[inventoryKey] = {
          ...(accountAfter.inventoryMeta[inventoryKey] || {}),
          name: line.name,
          source: 'shop',
          worth: line.unitPrice,
          kind: 'item',
        };
        product.stock -= line.quantity;
      }

      shopAfter.items = shopAfter.items.filter(product => product.stock > 0);
      const shopSaved = await client.db.set('berry:shops:' + interaction.guildId, shopsAfter);
      if (shopSaved !== true) {
        return interaction.reply({ content: 'The shop stock could not be saved. No items were bought.', ephemeral: true });
      }

      if (!await setEconomyData(client, interaction.guildId, interaction.user.id, accountAfter)) {
        const stockRestored = await client.db.set('berry:shops:' + interaction.guildId, shopsBefore).catch(() => false);
        return interaction.reply({
          content: stockRestored
            ? 'The purchase could not be saved, so shop stock was restored and no items were charged.'
            : 'The purchase could not be saved and I could not confirm stock was restored. Contact a server Admin before retrying.',
          ephemeral: true,
        });
      }

      const summary = purchaseLines.map(line =>
        '**' + line.quantity + ' × ' + line.name + '** (' + formatCurrency(line.unitPrice * line.quantity) + ')',
      ).join(', ');
      const unavailableNote = unavailableDetails.length
        ? '\\nNot purchased:\\n' + unavailableDetails.join('\\n')
        : '';
      return interaction.reply({
        content: '✅ Bought ' + summary + '. Total: **' + formatCurrency(total)
          + '**. Remaining balance: **' + formatCurrency(accountAfter.wallet) + '**.'
          + unavailableNote,
        ephemeral: true,
      });
    } catch (error) {
      return interaction.reply({ content: error.message || 'Purchase failed. Please try again.', ephemeral: true });
    } finally {
      await releaseShopPurchaseLock(client, lock).catch(() => {});
    }
  }
};
