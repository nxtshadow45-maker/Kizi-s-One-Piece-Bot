import { MessageFlags, SlashCommandBuilder, ChannelType } from 'discord.js';
import { buildLootPanel, isForumPost, loadLootPost } from '../../services/berryLootPosts.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

export default {
  data: new SlashCommandBuilder()
    .setName('checkloot')
    .setDescription('Search chests in a Forum post.')
    .addChannelOption(option => option.setName('location')
      .setDescription('Forum post to search, or leave empty to search this post')
      .addChannelTypes(ChannelType.PublicThread)),

  async execute(interaction, _config, client) {
    if (!interaction.inGuild()) {
      return interaction.reply({ content: 'Use /checkloot in a server Forum post.', flags: MessageFlags.Ephemeral });
    }
    const location = interaction.options.getChannel('location') || interaction.channel;
    if (!location || location.guildId !== interaction.guildId || !await isForumPost(location)) {
      return interaction.reply({
        content: 'Choose a Forum post. Forum channels cannot hold chests.',
        flags: MessageFlags.Ephemeral,
      });
    }
    if (!await InteractionHelper.safeDefer(interaction)) return;
    try {
      const { post } = await loadLootPost(client, interaction.guildId, location.id);
      if (!post?.chests?.length) {
        return interaction.editReply({ content: 'There are no chests in <#' + location.id + '>.', components: [] });
      }
      return interaction.editReply(buildLootPanel(location.id, post));
    } catch {
      return interaction.editReply({ content: 'I could not load the saved chests. Please try again.', components: [] });
    }
  },
};
