import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import {
  discoverPassage,
  loadPassages,
  matchPassage,
  SECRET_PASSAGE_OWNER_ID,
} from '../../services/secretUnlocks.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { logger } from '../../utils/logger.js';

function channelUrl(guildId, passage) {
  const id = passage.destinationThreadId || passage.destinationChannelId;
  return 'https://discord.com/channels/' + guildId + '/' + id;
}

export default {
  data: new SlashCommandBuilder()
    .setName('unlock')
    .setDescription('Search this location for a configured Secret Passage.'),

  async execute(interaction, _config, client) {
    if (!interaction.inGuild()) {
      return interaction.reply({ content: 'Use /unlock inside the RP server.', flags: MessageFlags.Ephemeral });
    }
    if (interaction.user.bot) {
      return interaction.reply({ content: 'Bots cannot discover Secret Passages.', flags: MessageFlags.Ephemeral });
    }
    if (!await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral })) return;

    try {
      const passages = await loadPassages(client, interaction.guildId);
      const passage = matchPassage(passages, interaction.channel);
      if (!passage || !passage.enabled) {
        return InteractionHelper.safeEditReply(interaction, {
          content: '**🔍 No Secret Passage Found**\nThere doesn’t appear to be anything unusual about this location.\n\nThere are no configured secret passages here.',
        });
      }

      if ((passage.discoveries || []).some(discovery => discovery.userId === interaction.user.id)) {
        return InteractionHelper.safeEditReply(interaction, {
          content: '**🔓 You already discovered this passage.**\n[Enter ' + passage.destinationName + '](' + channelUrl(interaction.guildId, passage) + ')',
          allowedMentions: { parse: [] },
        });
      }

      const result = await discoverPassage(client, interaction.guild, passage, interaction.user.id);
      const link = channelUrl(interaction.guildId, result.passage);
      if (result.alreadyDiscovered) {
        return InteractionHelper.safeEditReply(interaction, {
          content: '**🔓 You already discovered this passage.**\n[Enter ' + result.passage.destinationName + '](' + link + ')',
          allowedMentions: { parse: [] },
        });
      }

      const discoveryNumber = result.passage.discoveries.length;
      const destinationNote = result.passage.privacyNote
        ? '\n\nℹ️ ' + result.passage.privacyNote
        : '';
      await InteractionHelper.safeEditReply(interaction, {
        content: '**🔓 Hidden Passage Discovered!**\nYour exploration has revealed a hidden passage.\n\nYou have discovered: **' +
          result.passage.destinationName + '**\nYou have been granted access to the location.\n\n[Enter Location](' +
          link + ')' + destinationNote,
        allowedMentions: { parse: [] },
      });

      try {
        const owner = await client.users.fetch(SECRET_PASSAGE_OWNER_ID);
        const sourceId = result.passage.sourceThreadId || result.passage.sourceChannelId;
        const embed = new EmbedBuilder()
          .setColor(0x2ecc71)
          .setTitle('🔓 SECRET PASSAGE DISCOVERED')
          .setDescription('A player has discovered a configured hidden passage.')
          .addFields(
            { name: 'Player', value: '<@' + interaction.user.id + '> (' + interaction.user.username + ')', inline: false },
            { name: 'Source', value: '[' + result.passage.sourceName + '](https://discord.com/channels/' + interaction.guildId + '/' + sourceId + ')', inline: true },
            { name: 'Destination', value: '[' + result.passage.destinationName + '](' + link + ')', inline: true },
            { name: 'Discovery', value: '#' + discoveryNumber, inline: true },
          )
          .setTimestamp();
        await owner.send({ embeds: [embed], allowedMentions: { users: [interaction.user.id], parse: [] } });
      } catch (error) {
        logger.warn('Secret Passage discovery notification could not be sent to the owner:', error.message);
      }
    } catch (error) {
      return InteractionHelper.safeEditReply(interaction, {
        content: error?.message || 'I could not check this Secret Passage. No access was granted.',
      });
    }
  },
};
