import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import {
  createUnlockRequest,
  getUnlockRequests,
  pendingUnlocks,
  resolveForumPostLink,
  saveUnlockRequests,
} from '../../services/secretUnlocks.js';

export default {
  data: new SlashCommandBuilder()
    .setName('unlock')
    .setDescription('Request access to a private Secret Area.')
    .addStringOption(option => option.setName('character')
      .setDescription('Your One Piece RP character name')
      .setMinLength(1)
      .setMaxLength(80)
      .setRequired(true))
    .addStringOption(option => option.setName('forum_link')
      .setDescription('Discord link to the Forum post for the RP request')
      .setMaxLength(300)
      .setRequired(true))
    .addStringOption(option => option.setName('description')
      .setDescription('Why this character should unlock the area')
      .setMaxLength(1000)),

  async execute(interaction, _config, client) {
    if (!interaction.inGuild()) {
      return interaction.reply({ content: 'Use /unlock inside the server where the RP Forum post is.', flags: MessageFlags.Ephemeral });
    }
    const characterName = String(interaction.options.getString('character') || '').trim();
    if (!characterName || characterName.length > 80 || interaction.user.bot) {
      return interaction.reply({ content: 'Enter a character name between 1 and 80 characters.', flags: MessageFlags.Ephemeral });
    }
    if (!await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral })) return;

    try {
      const { thread, parent } = await resolveForumPostLink(
        interaction.guild,
        interaction.options.getString('forum_link'),
      );
      const requests = await getUnlockRequests(client, interaction.guildId);
      if (pendingUnlocks(requests).some(request => request.userId === interaction.user.id)) {
        return InteractionHelper.safeEditReply(interaction, {
          content: 'You already have a pending Secret Area request. Wait for it to be approved or declined before submitting another.',
        });
      }

      const request = createUnlockRequest({
        user: interaction.user,
        member: interaction.member,
        characterName,
        thread,
        parent,
        description: String(interaction.options.getString('description') || '').trim(),
      });
      if (!await saveUnlockRequests(client, interaction.guildId, [...requests, request])) {
        return InteractionHelper.safeEditReply(interaction, {
          content: 'I could not save your request. No access was changed; please try again later.',
        });
      }

      return InteractionHelper.safeEditReply(interaction, {
        content: 'Your Secret Area request **' + request.id + '** is pending review. Submitting it does not grant access. RP post: ' + request.forumUrl,
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      return InteractionHelper.safeEditReply(interaction, {
        content: error?.message || 'I could not submit the unlock request. Please check the Forum link and try again.',
      });
    }
  },
};
