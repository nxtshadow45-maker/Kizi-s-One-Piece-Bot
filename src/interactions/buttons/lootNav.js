import { buildLootPanel, loadLootPost, respondLootNavigation, deferLootNavigation } from '../../services/berryLootPosts.js';

export default {
  name: 'loot_nav',

  async execute(interaction, client, [threadId, chestValue, pageValue]) {
    const chestNumber = Number(chestValue);
    const page = Number(pageValue);
    if (!interaction.guildId || !threadId || !Number.isSafeInteger(chestNumber) || chestNumber < 0
      || !Number.isSafeInteger(page) || page < 0) {
      return respondLootNavigation(interaction, { content: 'Run /checkloot again to browse chests.', components: [] });
    }
    await deferLootNavigation(interaction);
    try {
      const { post } = await loadLootPost(client, interaction.guildId, threadId);
      return interaction.editReply(buildLootPanel(threadId, post, { chestNumber, page }));
    } catch {
      return interaction.editReply({ content: 'Could not load these chests. Try /checkloot again.', components: [] });
    }
  },
};
