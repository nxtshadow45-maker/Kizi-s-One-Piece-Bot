import { ChannelType, SlashCommandBuilder } from 'discord.js';
import { randomUUID } from 'node:crypto';
import { getEconomyData, setEconomyData, formatCurrency } from '../../utils/economy.js';
import { addInventoryCount } from '../../services/berryInventory.js';
import { isForumPost } from '../../services/berryLootPosts.js';
import { getMiningDeposits, rollMineral, saveMiningDeposits } from '../../services/miningSystem.js';

const MINE_COOLDOWN = 60 * 60 * 1000;
const activeMiners = new Set();

function itemKey(name) {
  return 'mineral_' + name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

async function publishMineResult(location, payload, user) {
  if (location.type === ChannelType.GuildForum) {
    return location.threads.create({
      name: ('Mining find — ' + user.username + ' — ' + Date.now()).slice(0, 100),
      message: payload,
      reason: 'Publish a mining result in the selected Forum',
    });
  }
  return location.send(payload);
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
      const now = Date.now();
      const account = await getEconomyData(client, interaction.guildId, interaction.user.id);
      const remaining = (account.lastMine || 0) + MINE_COOLDOWN - now;
      if (remaining > 0) {
        const minutes = Math.ceil(remaining / 60000);
        return interaction.reply({
          content: 'Your mining cooldown is active. Try again in **' + minutes + ' minute(s)**.',
          ephemeral: true,
        });
      }

      await interaction.deferReply({ ephemeral: true });
      const originalAccount = structuredClone(account);
      const depositsBefore = await getMiningDeposits(client, interaction.guildId, location.id);
      const depositsAfter = structuredClone(depositsBefore);
      let mineral;
      let minedFromCache = false;
      const availableIndex = depositsAfter.findIndex(entry => entry.quantity > 0);
      if (availableIndex >= 0) {
        mineral = { ...depositsAfter[availableIndex].mineral };
        depositsAfter[availableIndex].quantity -= 1;
        if (depositsAfter[availableIndex].quantity <= 0) depositsAfter.splice(availableIndex, 1);
        minedFromCache = true;
      } else {
        mineral = rollMineral();
      }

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
      const payload = {
        content: '⛏️ ' + interaction.user.toString() + ' found **' + mineral.name + '** (' + mineral.rarity.replaceAll('_', ' ') + ').\n'
          + 'Category: ' + mineral.category + ' · Value: **' + value + '**'
          + (minedFromCache ? '\nThis ore came from the staff-placed deposit.' : ''),
        allowedMentions: { users: [interaction.user.id], parse: [] },
      };
      let posted;
      try {
        posted = await publishMineResult(location, payload, interaction.user);
      } catch (error) {
        await setEconomyData(client, interaction.guildId, interaction.user.id, originalAccount);
        if (minedFromCache) await saveMiningDeposits(client, interaction.guildId, location.id, depositsBefore).catch(() => {});
        return interaction.editReply({ content: 'I could not post the mining result. Your inventory and the ore deposit were restored where storage allowed it.' });
      }

      const resultLocation = posted?.isThread?.() ? posted : location;
      const link = resultLocation?.id
        ? 'https://discord.com/channels/' + interaction.guildId + '/' + resultLocation.id
        : '';
      return interaction.editReply({
        content: 'You mined **' + mineral.name + '** and added it to inventory view.\n'
          + 'Rarity: **' + mineral.rarity.replaceAll('_', ' ') + '** · Category: **' + mineral.category + '** · Value: **' + value + '**'
          + (link ? '\nResult: ' + link : ''),
      });
    } finally {
      activeMiners.delete(lockKey);
    }
  },
};
