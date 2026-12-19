import { MessageFlags } from 'discord.js';
import { addInventoryCount } from '../../services/berryInventory.js';
import { buildLootPanel, lootOptionToken } from '../../services/berryLootPosts.js';
import { ensureChestNumbers, loadLootAccount, saveLootAccount, updateLoot } from '../../services/lootStorage.js';

function inventoryKeyFor(item) {
  const slug = item.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
  return 'loot_' + (slug || item.id);
}

export default {
  name: 'loot_take',

  async execute(interaction, client, [threadId]) {
    if (!interaction.guildId || !threadId || !interaction.values?.[0]) {
      return interaction.reply({ content: 'This loot selection is no longer available.', ephemeral: true });
    }
    const token = interaction.values[0];
    if (interaction.message?.flags?.has(MessageFlags.Ephemeral)) await interaction.deferUpdate();
    else await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    try {
      const result = await updateLoot(client, interaction.guildId, async (loot, connection) => {
        const post = loot.posts[threadId];
        if (!post) return { value: { status: 'missing' } };
        ensureChestNumbers(post, threadId);
        const match = post.chests.flatMap(chest => chest.items.map(item => ({ chest, item })))
          .find(({ chest, item }) => Number.isInteger(item.quantity) && item.quantity > 0 &&
            (token.includes('~') ? chest.id + '~' + item.id === token : lootOptionToken(chest.id, item.id) === token));
        if (!match) return { value: { status: 'unavailable', post } };
        const { chest, item } = match;
        const account = await loadLootAccount(connection, interaction.guildId, interaction.user.id);
        if (item.kind === 'berry') {
          const balance = (account.wallet || 0) + item.quantity;
          if (!Number.isSafeInteger(balance)) throw new Error('Your Berry balance is too high for this stack.');
          account.wallet = balance;
        } else {
          addInventoryCount(account, inventoryKeyFor(item), 1, item.name, {
            kind: item.kind || 'item',
            source: 'loot',
            category: item.category || 'Treasure',
            rarity: item.rarity || 'unknown',
            worth: Number.isSafeInteger(item.value) ? item.value : null,
            valueText: item.valueText || null,
            staffApprovalRequired: item.staffApprovalRequired === true,
          });
        }
        await saveLootAccount(connection, interaction.guildId, interaction.user.id, account);
        const quantity = item.kind === 'berry' ? item.quantity : 1;
        post.claimHistory ||= [];
        post.claimHistory.push({
          username: interaction.user.username, itemName: item.name, kind: item.kind, quantity, claimedAt: Date.now(),
        });
        post.claimHistory = post.claimHistory.slice(-25);
        if (item.kind === 'berry') item.quantity = 0;
        else item.quantity -= 1;
        post.updatedAt = Date.now();
        return { changed: true, value: { status: 'claimed', post, number: chest.number, name: item.name, quantity } };
      });
      if (result.status === 'missing') {
        return interaction.editReply({ content: 'This Forum post has no saved chests now.', components: [] });
      }
      if (result.status === 'unavailable') {
        return interaction.editReply(buildLootPanel(threadId, result.post));
      }
      const panel = buildLootPanel(threadId, result.post, { chestNumber: result.number });
      return interaction.editReply({ ...panel, content: 'Claimed **' + String(result.name).slice(0, 60) + '** × ' + result.quantity + '.\n' + panel.content });
    } catch {
      return interaction.editReply({ content: 'The claim could not be saved. Run /checkloot again to see the current chests.', components: [] });
    }
  },
};
