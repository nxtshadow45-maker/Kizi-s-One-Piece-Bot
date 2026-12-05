import { SlashCommandBuilder } from 'discord.js';
import { formatCurrency, getEconomyData, setEconomyData } from '../../utils/economy.js';
import {
  findInventoryEntry,
  inventoryEntries,
  inventoryToken,
  addInventoryCount,
  removeInventoryCount,
} from '../../services/berryInventory.js';

export default {
  data: new SlashCommandBuilder()
    .setName('give')
    .setDescription('Give a member an item or Berries from your character.')
    .addUserOption(option => option.setName('user')
      .setDescription('Member receiving the gift')
      .setRequired(true))
    .addStringOption(option => option.setName('item')
      .setDescription('Item from your inventory to give')
      .setAutocomplete(true))
    .addIntegerOption(option => option.setName('amount')
      .setDescription('How many items to give (defaults to 1)')
      .setMinValue(1)
      .setMaxValue(99))
    .addIntegerOption(option => option.setName('berries')
      .setDescription('Berries to give instead of an item')
      .setMinValue(1)
      .setMaxValue(2147483647)),

  async autocomplete(interaction, client) {
    const focused = String(interaction.options.getFocused() || '').toLowerCase();
    const account = await getEconomyData(client, interaction.guildId, interaction.user.id);
    const choices = inventoryEntries(account)
      .filter(item => item.name.toLowerCase().includes(focused))
      .slice(0, 25)
      .map(item => ({
        name: (item.name + ' × ' + item.count).slice(0, 100),
        value: inventoryToken(item.key),
      }));
    return interaction.respond(choices);
  },

  async execute(interaction, _config, client) {
    const recipient = interaction.options.getUser('user');
    if (!recipient || recipient.bot || recipient.id === interaction.user.id) {
      return interaction.reply({ content: 'Choose another human member to receive the gift.', ephemeral: true });
    }

    const senderAccount = await getEconomyData(client, interaction.guildId, interaction.user.id);
    const berries = interaction.options.getInteger('berries');
    const itemToken = interaction.options.getString('item');
    const amount = interaction.options.getInteger('amount') || 1;
    if ((berries && itemToken) || (!berries && !itemToken)) {
      return interaction.reply({ content: 'Choose either an item or a Berry amount to give.', ephemeral: true });
    }
    if (berries && interaction.options.getInteger('amount')) {
      return interaction.reply({ content: 'The amount option is only used when giving an item.', ephemeral: true });
    }

    const recipientAccount = await getEconomyData(client, interaction.guildId, recipient.id);
    const originalRecipient = structuredClone(recipientAccount);

    if (berries) {
      if ((senderAccount.wallet || 0) < berries) {
        return interaction.reply({
          content: 'You only have ' + formatCurrency(senderAccount.wallet || 0) + '.',
          ephemeral: true,
        });
      }
      if (!Number.isSafeInteger((recipientAccount.wallet || 0) + berries)) {
        return interaction.reply({
          content: 'That transfer would exceed the recipient’s safe Berry balance limit.',
          ephemeral: true,
        });
      }

      senderAccount.wallet -= berries;
      recipientAccount.wallet = (recipientAccount.wallet || 0) + berries;
      if (!await setEconomyData(client, interaction.guildId, recipient.id, recipientAccount)) {
        return interaction.reply({ content: 'I could not save the recipient’s Berry balance. Nothing was sent.', ephemeral: true });
      }
      if (!await setEconomyData(client, interaction.guildId, interaction.user.id, senderAccount)) {
        await setEconomyData(client, interaction.guildId, recipient.id, originalRecipient);
        return interaction.reply({ content: 'The Berry transfer could not be saved. Please try again.', ephemeral: true });
      }
      return interaction.reply({
        content: 'Sent **' + formatCurrency(berries) + '** to ' + recipient.toString() + '.',
        ephemeral: true,
      });
    }

    const item = findInventoryEntry(senderAccount, itemToken);
    if (item?.metadata.kind === 'chest') {
      return interaction.reply({ content: 'Owned storage chests cannot be gifted. Use /placechest or /storechest.', ephemeral: true });
    }
    if (!item) {
      return interaction.reply({ content: 'That item is no longer in your inventory. Select it again from the item list.', ephemeral: true });
    }
    if (!removeInventoryCount(senderAccount, item.key, amount)) {
      return interaction.reply({ content: 'You do not have that many **' + item.name + '**.', ephemeral: true });
    }
    addInventoryCount(recipientAccount, item.key, amount, item.name, item.metadata);

    if (!await setEconomyData(client, interaction.guildId, recipient.id, recipientAccount)) {
      return interaction.reply({ content: 'I could not save the recipient’s inventory. Nothing was transferred.', ephemeral: true });
    }
    if (!await setEconomyData(client, interaction.guildId, interaction.user.id, senderAccount)) {
      await setEconomyData(client, interaction.guildId, recipient.id, originalRecipient);
      return interaction.reply({ content: 'The item transfer could not be saved. Please try again.', ephemeral: true });
    }
    return interaction.reply({
      content: '🎁 Gave **' + amount + ' × ' + item.name + '** to ' + recipient.toString() + '.',
      ephemeral: true,
    });
  },
};
