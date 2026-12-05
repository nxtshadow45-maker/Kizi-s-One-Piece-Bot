import { SlashCommandBuilder } from 'discord.js';
import { getEconomyData, setEconomyData } from '../../utils/economy.js';
import { findInventoryEntry, inventoryEntries, inventoryToken, addInventoryCount, removeInventoryCount } from '../../services/berryInventory.js';
import { ensureOwnedChests, findOwnedChest, normalizeChestContents, storageContentsCount, storageEntryToken } from '../../services/playerChests.js';

const actions = [
  { name: 'Store an item', value: 'deposit' },
  { name: 'Take an item out', value: 'withdraw' },
  { name: 'View chest contents', value: 'view' },
];

function findStored(chest, token) {
  return normalizeChestContents(chest).find(entry => storageEntryToken(chest.id, entry.key) === token) || null;
}

export default {
  data: new SlashCommandBuilder()
    .setName('store')
    .setDescription('Store or retrieve items in your owned storage chests.')
    .addStringOption(option => option.setName('action')
      .setDescription('Choose how to use your chest')
      .addChoices(...actions)
      .setRequired(true))
    .addStringOption(option => option.setName('chest')
      .setDescription('Choose a storage chest you own')
      .setAutocomplete(true)
      .setRequired(true))
    .addStringOption(option => option.setName('item')
      .setDescription('Choose an inventory item or stored item')
      .setAutocomplete(true))
    .addIntegerOption(option => option.setName('amount')
      .setDescription('How many items (defaults to 1)')
      .setMinValue(1)
      .setMaxValue(5)),

  async autocomplete(interaction, client) {
    const account = await getEconomyData(client, interaction.guildId, interaction.user.id);
    const chests = ensureOwnedChests(account);
    const focused = interaction.options.getFocused(true);
    const query = String(focused.value || '').toLowerCase();

    if (focused.name === 'chest') {
      return interaction.respond(chests
        .filter(chest => chest.name.toLowerCase().includes(query))
        .slice(0, 25)
        .map(chest => ({
          name: (chest.name + ' — ' + (chest.status === 'placed' ? 'placed in Forum' : storageContentsCount(chest) + '/5 stored')).slice(0, 100),
          value: chest.id,
        })));
    }

    const chest = findOwnedChest(account, interaction.options.getString('chest'));
    if (!chest) return interaction.respond([]);
    const action = interaction.options.getString('action');
    if (action === 'withdraw') {
      return interaction.respond(normalizeChestContents(chest)
        .filter(entry => entry.quantity > 0 && entry.name.toLowerCase().includes(query))
        .slice(0, 25)
        .map(entry => ({
          name: (entry.name + ' × ' + entry.quantity).slice(0, 100),
          value: storageEntryToken(chest.id, entry.key),
        })));
    }

    return interaction.respond(inventoryEntries(account)
      .filter(entry => entry.metadata.kind !== 'chest' && entry.name.toLowerCase().includes(query))
      .slice(0, 25)
      .map(entry => ({
        name: (entry.name + ' × ' + entry.count).slice(0, 100),
        value: inventoryToken(entry.key),
      })));
  },

  async execute(interaction, _config, client) {
    const action = interaction.options.getString('action');
    const account = await getEconomyData(client, interaction.guildId, interaction.user.id);
    const chest = findOwnedChest(account, interaction.options.getString('chest'));
    if (!chest) return interaction.reply({ content: 'Choose a storage chest that you own.', ephemeral: true });

    if (action === 'view') {
      const entries = normalizeChestContents(chest);
      const lines = entries.length
        ? entries.map(entry => '• **' + entry.name + '** × ' + entry.quantity + (Number.isSafeInteger(entry.metadata?.worth) ? ' — ' + entry.metadata.worth.toLocaleString() + ' Beli each' : ' — value not listed'))
        : ['Empty'];
      return interaction.reply({
        content: '📦 **' + chest.name + '** — ' + storageContentsCount(chest) + '/5 items\n' + lines.join('\n'),
        ephemeral: true,
      });
    }

    if (chest.status !== 'inventory') {
      return interaction.reply({ content: 'Store or retrieve items only while the chest is in your inventory. Use /storechest first if it is placed in a Forum post.', ephemeral: true });
    }
    const token = interaction.options.getString('item');
    if (!token) return interaction.reply({ content: 'Choose an item for this action.', ephemeral: true });
    const amount = interaction.options.getInteger('amount') || 1;
    const originalAccount = structuredClone(account);
    let itemName = '';

    if (action === 'deposit') {
      const entry = findInventoryEntry(account, token);
      if (!entry || entry.metadata.kind === 'chest') {
        return interaction.reply({ content: 'Choose a regular item from your inventory. Storage chests cannot be stored inside another chest.', ephemeral: true });
      }
      if (amount > entry.count) return interaction.reply({ content: 'You only have ' + entry.count + ' × ' + entry.name + '.', ephemeral: true });
      itemName = entry.name;
      if (storageContentsCount(chest) + amount > 5) {
        return interaction.reply({ content: 'That chest holds 5 items total. It currently contains ' + storageContentsCount(chest) + '.', ephemeral: true });
      }
      if (!removeInventoryCount(account, entry.key, amount)) {
        return interaction.reply({ content: 'That amount is no longer available in your inventory.', ephemeral: true });
      }
      const stored = normalizeChestContents(chest).find(item => item.key === entry.key);
      if (stored) stored.quantity += amount;
      else normalizeChestContents(chest).push({
        key: entry.key,
        name: entry.name,
        metadata: { ...entry.metadata },
        quantity: amount,
      });
    } else if (action === 'withdraw') {
      const stored = findStored(chest, token);
      if (!stored || stored.quantity < amount) {
        return interaction.reply({ content: 'That item is no longer stored in this chest.', ephemeral: true });
      }
      itemName = stored.name;
      addInventoryCount(account, stored.key, amount, stored.name, stored.metadata);
      stored.quantity -= amount;
      if (stored.quantity <= 0) chest.contents = chest.contents.filter(entry => entry.key !== stored.key);
    } else {
      return interaction.reply({ content: 'Choose Store, Take an item out, or View chest contents.', ephemeral: true });
    }

    if (!await setEconomyData(client, interaction.guildId, interaction.user.id, account)) {
      await setEconomyData(client, interaction.guildId, interaction.user.id, originalAccount);
      return interaction.reply({ content: 'I could not save the chest change. Your items were restored where storage allowed it.', ephemeral: true });
    }

    return interaction.reply({
      content: action === 'deposit'
        ? '📦 Stored **' + amount + ' × ' + itemName + '** in **' + chest.name + '**. Capacity: ' + storageContentsCount(chest) + '/5.'
        : '🎒 Took **' + amount + ' × ' + itemName + '** out of **' + chest.name + '**.',
      ephemeral: true,
    });
  },
};
