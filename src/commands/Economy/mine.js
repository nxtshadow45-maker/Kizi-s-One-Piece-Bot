import { ChannelType, SlashCommandBuilder } from 'discord.js';
import { getEconomyData, setEconomyData, formatCurrency } from '../../utils/economy.js';
import { addInventoryCount } from '../../services/berryInventory.js';
import { isForumPost } from '../../services/berryLootPosts.js';
import { getMiningDeposits, saveMiningDeposits } from '../../services/miningSystem.js';

const MINE_COOLDOWN = 60 * 60 * 1000;
const activeMiners = new Set();

function itemKey(name) {
  return 'mineral_' + name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

export default {
  data: new SlashCommandBuilder()
    .setName('mine')
    .setDescription('Mine for minerals at a Forum location and add your find to inventory.')
    .addStringOption(option => option.setName('action')
      .setDescription('Mining action')
      .addChoices({ name: 'Mine for minerals', value: 'mine' })
      .setRequired(true))
    .addChannelOption(option => option.setName('location')
      .setDescription('Choose a Forum or a post inside a Forum')
      .addChannelTypes(ChannelType.GuildForum, ChannelType.PublicThread)
      .setRequired(true)),

  async execute(interaction, _config, client) {
    if (!interaction.inGuild()) {
      return interaction.reply({ content: 'Use mining inside a server.', ephemeral: true });
    }
    if (interaction.options.getString('action') !== 'mine') {
      return interaction.reply({ content: 'Choose the mine action.', ephemeral: true });
    }

    const location = interaction.options.getChannel('location');
    if (!location || location.guildId !== interaction.guildId
      || (location.type !== ChannelType.GuildForum && !await isForumPost(location))) {
      return interaction.reply({ content: 'Choose a Forum channel or a post inside a Forum.', ephemeral: true });
    }

    const lockKey = interaction.guildId + ':' + interaction.user.id;
    if (activeMiners.has(lockKey)) {
      return interaction.reply({ content: 'Your mining attempt is already being processed.', ephemeral: true });
    }
    activeMiners.add(lockKey);

    try {
      await interaction.deferReply({ ephemeral: true });
      const depositsBefore = await getMiningDeposits(client, interaction.guildId, location.id);
      const depositsAfter = structuredClone(depositsBefore);
      const availableIndex = depositsAfter.findIndex(entry =>
        entry && Number.isSafeInteger(Number(entry.quantity)) && Number(entry.quantity) > 0
        && entry.mineral && typeof entry.mineral.name === 'string',
      );
      if (availableIndex < 0) {
        return interaction.editReply({
          content: 'No ores were found here. An Admin must place an ore deposit with /pickore in this Forum post first.',
        });
      }

      const now = Date.now();
      const account = await getEconomyData(client, interaction.guildId, interaction.user.id);
      const remaining = (account.lastMine || 0) + MINE_COOLDOWN - now;
      if (remaining > 0) {
        const minutes = Math.ceil(remaining / 60000);
        return interaction.editReply({
          content: 'Your mining cooldown is active. Try again in **' + minutes + ' minute(s)**.',
        });
      }

      const originalAccount = structuredClone(account);
      const mineral = { ...depositsAfter[availableIndex].mineral };
      depositsAfter[availableIndex].quantity = Number(depositsAfter[availableIndex].quantity) - 1;
      if (depositsAfter[availableIndex].quantity <= 0) depositsAfter.splice(availableIndex, 1);

      addInventoryCount(account, itemKey(mineral.name), 1, mineral.name, {
        kind: 'mineral',
        source: 'mining',
        category: mineral.category,
        rarity: mineral.rarity,
        worth: Number.isSafeInteger(mineral.value) ? mineral.value : null,
        valueText: mineral.valueText || null,
      });
      account.lastMine = now;

      if (!await setEconomyData(client, interaction.guildId, interaction.user.id, account)) {
        return interaction.editReply({ content: 'I could not save your mining find. Nothing was taken from the location.' });
      }
      if (minedFromCache && !await saveMiningDeposits(client, interaction.guildId, location.id, depositsAfter)) {
        await setEconomyData(client, interaction.guildId, interaction.user.id, originalAccount);
        return interaction.editReply({ content: 'I could not update the ore deposit, so your inventory was restored.' });
      }

      const value = Number.isSafeInteger(mineral.value) ? formatCurrency(mineral.value) : (mineral.valueText || 'Value not supplied');
      return interaction.editReply({
        content: '⛏️ You mined **' + mineral.name + '** from the staff-placed deposit and added it to inventory view.\\n'
          + 'Rarity: **' + mineral.rarity.replaceAll('_', ' ') + '** · Category: **' + mineral.category + '** · Value: **' + value + '**',
      });
    } finally {
      activeMiners.delete(lockKey);
    }
  },
};
