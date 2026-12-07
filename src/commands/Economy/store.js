import { SlashCommandBuilder } from 'discord.js';
import { getEconomyData, getEconomyDataForAutocomplete, setEconomyData } from '../../utils/economy.js';
import { findInventoryEntry, inventoryEntries, inventoryToken, addInventoryCount, removeInventoryCount } from '../../services/berryInventory.js';
import { ensureOwnedChests, findOwnedChest, normalizeChestContents, ownedChestChoiceName, storageContentsCount, storageEntryToken, syncChestInventoryRecord } from '../../services/playerChests.js';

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
    const account = await getEconomyDataForAutocomplete(client, interaction.guildId, interaction.user.id);
    const chests = ensureOwnedChests(account, interaction.user.id);
    const focused = interaction.options.getFocused(true);
    const query = String(focused.value || '').toLowerCase();

    if (focused.name === 'chest') {
      return interaction.respond(chests
        .filter(chest => chest.name.toLowerCase().includes(query))
        .slice(0, 25)
        .map(chest => ({
          name: ownedChestChoiceName(chest),
          value: chest.id,
        })));
    }

    const chest = findOwnedChest(account, interaction.options.getString('chest'), interaction.user.id);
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
    await interaction.deferReply({ ephemeral: true });
    const action = interaction.options.getString('action');
    const account = await getEconomyData(client, interaction.guildId, interaction.user.id);
    const chest = findOwnedChest(account, interaction.options.getString('chest'), interaction.user.id);
    if (!chest) {
      const ownedCount = ensureOwnedChests(account, interaction.user.id).length;
      return interaction.editReply({ content: ownedCount
        ? 'I could not match that chest selection. Choose one of the chest suggestions, or enter its exact name if it is unique.'
        : 'I could not find any saved storage chests on your account. Your chest inventory entry will be used to recover it when available.' });
    }

    if (action === 'view') {
      const entries = normalizeChestContents(chest);
      const lines = entries.length
        ? entries.map(entry => '• **' + entry.name + '** × ' + entry.quantity + (Number.isSafeInteger(entry.metadata?.worth) ? ' — ' + entry.metadata.worth.toLocaleString() + ' Beli each' : ' — value not listed'))
        : ['Empty'];
      return interaction.editReply({
        content: '📦 **' + chest.name + '** — ' + storageContentsCount(chest) + '/5 items\n' + lines.join('\n'),
        });
    }

    if (chest.status !== 'inventory') {
      return interaction.editReply({ content: 'Store or retrieve items only while the chest is in your inventory. Use /storechest first if it is placed in a Forum post.' });
    }
    const token = interaction.options.getString('item');
    if (!token) return interaction.editReply({ content: 'Choose an item for this action.' });
    const amount = interaction.options.getInteger('amount') || 1;
    const originalAccount = structuredClone(account);
    let itemName = '';

    if (action === 'deposit') {
      const entry = findInventoryEntry(account, token);
      if (!entry || entry.metadata.kind === 'chest') {
        return interaction.editReply({ content: 'Choose a regular item from your inventory. Storage chests cannot be stored inside another chest.' });
      }
      if (amount > entry.count) return interaction.editReply({ content: 'You only have ' + entry.count + ' × ' + entry.name + '.' });
      itemName = entry.name;
      if (storageContentsCount(chest) + amount > 5) {
        return interaction.editReply({ content: 'That chest holds 5 items total. It currently contains ' + storageContentsCount(chest) + '.' });
      }
      if (!removeInventoryCount(account, entry.key, amount)) {
        return interaction.editReply({ content: 'That amount is no longer available in your inventory.' });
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
        return interaction.editReply({ content: 'That item is no longer stored in this chest.' });
      }
      itemName = stored.name;
      addInventoryCount(account, stored.key, amount, stored.name, stored.metadata);
      stored.quantity -= amount;
      if (stored.quantity <= 0) chest.contents = chest.contents.filter(entry => entry.key !== stored.key);
    } else {
      return interaction.editReply({ content: 'Choose Store, Take an item out, or View chest contents.' });
    }

    syncChestInventoryRecord(account, chest);
    if (!await setEconomyData(client, interaction.guildId, interaction.user.id, account)) {
      await setEconomyData(client, interaction.guildId, interaction.user.id, originalAccount);
      return interaction.editReply({ content: 'I could not save the chest change. Your items were restored where storage allowed it.' });
    }

    return interaction.editReply({
      content: action === 'deposit'
        ? '📦 Stored **' + amount + ' × ' + itemName + '** in **' + chest.name + '**. Capacity: ' + storageContentsCount(chest) + '/5.'
        : '🎒 Took **' + amount + ' × ' + itemName + '** out of **' + chest.name + '**.',
    });
  },
};
