import { ChannelType, SlashCommandBuilder } from 'discord.js';
import { getEconomyData, formatCurrency, setEconomyData } from '../../utils/economy.js';
import { inventoryEntries } from '../../services/berryInventory.js';
import { isConfiguredOwner, isStaff } from '../../services/berryRpg.js';
import { isForumPost } from '../../services/berryLootPosts.js';
import { getMiningDeposits, saveMiningDeposits } from '../../services/miningSystem.js';

async function deleteOreDepositMessages(location, client) {
  let before;
  let deleted = 0;
  let failed = 0;

  while (true) {
    let messages;
    try {
      messages = await location.messages.fetch({ limit: 100, ...(before ? { before } : {}) });
    } catch {
      return { deleted, failed, scanFailed: true };
    }

    if (messages.size === 0) break;
    for (const message of messages.values()) {
      if (message.author?.id !== client.user?.id
        || !String(message.content || '').startsWith('⛏️ **Ore Deposit**')) continue;
      try {
        await message.delete();
        deleted += 1;
      } catch {
        failed += 1;
      }
    }

    const oldestMessage = messages.last();
    if (messages.size < 100 || !oldestMessage?.id) break;
    before = oldestMessage.id;
  }

  return { deleted, failed, scanFailed: false };
}

export default {
  data: new SlashCommandBuilder()
    .setName('clear')
    .setDescription('Clear inventory, Berry balances, or ore deposits (Admin and owner).')
    .addSubcommand(sub => sub.setName('ores').setDescription('Clear all ore deposits from a Forum post (owner only).')
      .addChannelOption(option => option.setName('location').setDescription('Forum post to clear').addChannelTypes(ChannelType.PublicThread).setRequired(true)))
    .addSubcommand(sub => sub.setName('inventory').setDescription('Clear all carried and held items from a member.')
      .addUserOption(option => option.setName('user').setDescription('Member whose items will be cleared').setRequired(true)))
    .addSubcommand(sub => sub.setName('berries').setDescription('Set a member’s Berry wallet balance to zero.')
      .addUserOption(option => option.setName('user').setDescription('Member whose Berry wallet will be cleared').setRequired(true))),

  async execute(interaction, config, client) {
    const action = interaction.options.getSubcommand();
    if (action === 'ores') {
      if (!isConfiguredOwner(interaction)) {
        return interaction.reply({ content: 'Only the configured bot owner can use /clear ores.', ephemeral: true });
      }

      const location = interaction.options.getChannel('location');
      if (!location || location.guildId !== interaction.guildId
        || location.type !== ChannelType.PublicThread || !await isForumPost(location)) {
        return interaction.reply({ content: 'Choose a Forum post in this server.', ephemeral: true });
      }

      await interaction.deferReply({ ephemeral: true });
      const deposits = await getMiningDeposits(client, interaction.guildId, location.id);
      const oreUnits = deposits.reduce((total, entry) => total + Math.max(0, Number(entry?.quantity) || 0), 0);
      if (!await saveMiningDeposits(client, interaction.guildId, location.id, [])) {
        return interaction.editReply({ content: 'I could not clear the saved ore deposits. Nothing was cleared.' });
      }

      const messages = await deleteOreDepositMessages(location, client);
      if (messages.scanFailed) {
        return interaction.editReply({
          content: 'Cleared the saved ore deposits, but I could not read this Forum post to remove its ore messages. Check my View Channel and Read Message History permissions, then run /clear ores again.',
        });
      }

      const note = messages.failed
        ? ' Some ore messages could not be deleted; check my message permissions.'
        : '';
      const clearedCount = oreUnits || messages.deleted;
      if (clearedCount === 0 && messages.deleted === 0) {
        return interaction.editReply({ content: 'There were no ore deposits in that Forum post.' });
      }
      return interaction.editReply({
        content: 'Cleared **' + clearedCount + '** ore unit(s) from <#' + location.id + '> and deleted **'
          + messages.deleted + '** ore message(s).' + note,
        allowedMentions: { parse: [] },
      });
    }

    if (!isStaff(interaction)) {
      return interaction.reply({ content: 'This command requires the Admin role.', ephemeral: true });
    }

    const user = interaction.options.getUser('user');
    if (!user || user.bot) {
      return interaction.reply({ content: 'Choose a human member of this server.', ephemeral: true });
    }

    const account = await getEconomyData(client, interaction.guildId, user.id);
    if (action === 'inventory') {
      const entries = inventoryEntries(account);
      const itemCount = entries.reduce((total, item) => total + item.count, 0);
      const heldItem = account.heldItem?.name || null;
      account.inventory = {};
      account.inventoryMeta = {};
      account.heldItem = null;

      if (!(await setEconomyData(client, interaction.guildId, user.id, account))) {
        return interaction.reply({ content: 'I could not save the inventory change. Nothing was cleared.', ephemeral: true });
      }

      const heldText = heldItem ? ' Their held item, **' + heldItem + '**, was cleared too.' : '';
      return interaction.reply({
        content: '🏴‍☠️ Cleared **' + itemCount + '** item(s) from **' + user.username + '**’s inventory.' + heldText,
        ephemeral: true,
      });
    }

    const clearedBerries = Number(account.wallet) || 0;
    account.wallet = 0;
    if (!(await setEconomyData(client, interaction.guildId, user.id, account))) {
      return interaction.reply({ content: 'I could not save the Berry balance change. Nothing was cleared.', ephemeral: true });
    }

    return interaction.reply({
      content: '<:Berry:1573798988988031087> Cleared **' + formatCurrency(clearedBerries) + '** from **' + user.username + '**’s Berry wallet.',
      ephemeral: true,
    });
  }
};
