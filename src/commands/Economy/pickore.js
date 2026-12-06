import { ChannelType, SlashCommandBuilder } from 'discord.js';
import { randomUUID } from 'node:crypto';
import { isConfiguredOwner } from '../../services/berryRpg.js';
import { isForumPost } from '../../services/berryLootPosts.js';
import { MINING_MINERALS, MINING_RARITY_LABELS } from '../../services/miningCatalogue.js';
import { findMineral, getMiningDeposits, rollPickOre, saveMiningDeposits } from '../../services/miningSystem.js';

const actions = [
  { name: 'Place a specific ore', value: 'pick' },
  { name: 'Generate Common (Common or Uncommon)', value: 'generate_common' },
  { name: 'Generate Rare (mostly Uncommon)', value: 'generate_rare' },
  { name: 'Generate Epic (mostly Rare)', value: 'generate_epic' },
  { name: 'Generate Legendary (Rare or higher)', value: 'generate_legendary' },
];

function valueLabel(mineral) {
  return Number.isSafeInteger(mineral.value) ? mineral.value.toLocaleString() + ' Beli' : (mineral.valueText || 'Value not supplied');
}

export default {
  data: new SlashCommandBuilder()
    .setName('pickore')
    .setDescription('Place a mineral deposit in a Forum post (owner only).')
    .addStringOption(option => option.setName('action')
      .setDescription('Choose a specific ore or generate one from a rarity pool')
      .addChoices(...actions)
      .setRequired(true))
    .addChannelOption(option => option.setName('location')
      .setDescription('Choose a Forum or a post inside a Forum')
      .addChannelTypes(ChannelType.GuildForum, ChannelType.PublicThread)
      .setRequired(true))
    .addIntegerOption(option => option.setName('quantity')
      .setDescription('Number of pieces to place (1 to 100)')
      .setMinValue(1)
      .setMaxValue(100)
      .setRequired(true))
    .addStringOption(option => option.setName('ore')
      .setDescription('Mineral to place when using the specific ore action')
      .setAutocomplete(true)),

  async autocomplete(interaction) {
    if (!isConfiguredOwner(interaction)) return interaction.respond([]);
    const focused = String(interaction.options.getFocused() || '').toLowerCase();
    return interaction.respond(MINING_MINERALS
      .filter(mineral => mineral.name.toLowerCase().includes(focused))
      .slice(0, 25)
      .map(mineral => ({
        name: (mineral.name + ' — ' + MINING_RARITY_LABELS[mineral.rarity] + ' — ' + valueLabel(mineral)).slice(0, 100),
        value: mineral.id,
      })));
  },

  async execute(interaction, _config, client) {
    if (!isConfiguredOwner(interaction)) return interaction.reply({ content: 'Only the configured bot owner can use /pickore.', ephemeral: true });
    const location = interaction.options.getChannel('location');
    if (!location || location.guildId !== interaction.guildId
      || (location.type !== ChannelType.GuildForum && !await isForumPost(location))) {
      return interaction.reply({ content: 'Choose a Forum channel or a post inside a Forum.', ephemeral: true });
    }

    const action = interaction.options.getString('action');
    const quantity = interaction.options.getInteger('quantity');
    const selectedOre = interaction.options.getString('ore');
    let mineral = null;
    if (action === 'pick') {
      mineral = findMineral(selectedOre);
      if (!mineral) return interaction.reply({ content: 'Choose an ore from the mineral list for the specific ore action.', ephemeral: true });
    } else {
      mineral = rollPickOre(action);
    }

    await interaction.deferReply({ ephemeral: true });
    let target = location;
    let createdPost = null;
    let postedMessage = null;
    try {
      if (location.type === ChannelType.GuildForum) {
        createdPost = await location.threads.create({
          name: ('Ore Deposit — ' + mineral.name).slice(0, 100),
          message: {
            content: '⛏️ **Ore Deposit**\n' + mineral.name + ' · ' + MINING_RARITY_LABELS[mineral.rarity]
              + ' · ' + valueLabel(mineral) + '\n**Quantity:** ' + quantity
              + '\nUse /mine and select this Forum post to collect it.',
            allowedMentions: { parse: [] },
          },
          reason: 'Staff placed a mining deposit',
        });
        target = createdPost;
      }

      const depositsBefore = await getMiningDeposits(client, interaction.guildId, target.id);
      const depositsAfter = [...depositsBefore, {
        id: 'ore-deposit:' + randomUUID(),
        mineral: { ...mineral },
        quantity,
        createdAt: Date.now(),
        placedBy: interaction.user.id,
      }];
      if (!createdPost) {
        postedMessage = await target.send({
          content: '⛏️ **Ore Deposit**\n' + mineral.name + ' · ' + MINING_RARITY_LABELS[mineral.rarity]
            + ' · ' + valueLabel(mineral) + '\n**Quantity:** ' + quantity
            + '\nUse /mine and select this Forum post to collect it.',
          allowedMentions: { parse: [] },
        });
      }
      if (!await saveMiningDeposits(client, interaction.guildId, target.id, depositsAfter)) {
        throw new Error('Could not save the deposit.');
      }
      return interaction.editReply({
        content: 'Placed **' + quantity + ' × ' + mineral.name + '** in Forum post <#' + target.id + '>. Players can collect it with /mine.',
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      if (postedMessage) await postedMessage.delete().catch(() => {});
      if (createdPost) await createdPost.delete('Ore deposit could not be saved').catch(() => {});
      return interaction.editReply({ content: 'The ore deposit could not be saved or posted. Check Forum permissions and try again.' });
    }
  },
};
