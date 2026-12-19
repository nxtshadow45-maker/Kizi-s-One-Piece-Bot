import { buildLootPanel, loadLootPost, respondLootNavigation } from '../../services/berryLootPosts.js';

export default {
  name: 'loot_browse',

  async execute(interaction, client, [threadId]) {
    const chestNumber = Number(interaction.values?.[0]);
    if (!interaction.guildId || !threadId || !Number.isSafeInteger(chestNumber) || chestNumber < 1) {
      return respondLootNavigation(interaction, { content: 'Run /checkloot again to choose a chest.', components: [] });
    }
    try {
      const { post } = await loadLootPost(client, interaction.guildId, threadId);
      return respondLootNavigation(interaction, buildLootPanel(threadId, post, { chestNumber }));
    } catch {
      return respondLootNavigation(interaction, { content: 'Could not load this chest. Try /checkloot again.', components: [] });
    }
  },
};
