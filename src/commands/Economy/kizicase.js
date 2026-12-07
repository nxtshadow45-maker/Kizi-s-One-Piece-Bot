import { randomUUID } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  MessageFlags,
  SlashCommandBuilder,
  escapeMarkdown,
} from 'discord.js';
import { getEconomyDataForAutocomplete, getEconomyData, formatCurrency } from '../../utils/economy.js';
import { inventoryEntries, findInventoryEntry, inventoryToken } from '../../services/berryInventory.js';
import { CASE_BERRY_TOKEN, depositCaseItem } from '../../services/caseDrops.js';
import { isForumPost } from '../../services/berryLootPosts.js';
import { isStaff } from '../../services/berryRpg.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

function errorText(error) {
  const message = String(error?.message || '');
  if (/^(Choose a valid|You do not have|You only have|That item is no longer|That quantity is no longer|Storage chests cannot)/i.test(message)) {
    return message;
  }
  return 'The case deposit could not be saved. Your inventory was not changed. Please try again.';
}

export default {
  data: new SlashCommandBuilder()
    .setName('kizicase')
    .setDescription('Admin: add an item from your inventory to a Forum post case.')
    .addChannelOption(option => option.setName('post')
      .setDescription('Forum post where members can claim this item')
      .addChannelTypes(ChannelType.PublicThread)
      .setRequired(true))
    .addStringOption(option => option.setName('item')
      .setDescription('Item or Berries from your inventory')
      .setRequired(true)
      .setAutocomplete(true))
    .addIntegerOption(option => option.setName('amount')
      .setDescription('Quantity to add (defaults to 1)')
      .setMinValue(1)
      .setMaxValue(2147483647)),

  async autocomplete(interaction, client) {
    if (!isStaff(interaction)) return interaction.respond([]);
    try {
      const account = await getEconomyDataForAutocomplete(client, interaction.guildId, interaction.user.id);
      const focused = String(interaction.options.getFocused() || '').toLowerCase();
      const showBerries = account.wallet > 0 && 'berries'.includes(focused);
      const options = inventoryEntries(account)
        .filter(item => item.metadata.kind !== 'chest'
          && item.metadata.source !== 'player_storage'
          && !item.key.startsWith('owned_chest_')
          && item.name.toLowerCase().includes(focused))
        .slice(0, showBerries ? 24 : 25)
        .map(item => ({
          name: (item.name + ' × ' + item.count).slice(0, 100),
          value: inventoryToken(item.key),
        }));
      if (showBerries) options.push({
        name: ('Berries — ' + formatCurrency(account.wallet)).slice(0, 100),
        value: CASE_BERRY_TOKEN,
      });
      return interaction.respond(options.slice(0, 25));
    } catch (error) {
      logger.warn('Kizicase autocomplete could not load saved inventory:', { error: error.message });
      return interaction.respond([]);
    }
  },

  async execute(interaction, _config, client) {
    if (!interaction.deferred && !await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral })) return;
    if (!isStaff(interaction)) {
      return interaction.editReply({ content: '❌ This command is limited to members with the Admin role.' });
    }

    const post = interaction.options.getChannel('post', true);
    if (!await isForumPost(post)) {
      return interaction.editReply({ content: 'Choose a post inside a Forum. Regular channels and Forum parent channels cannot hold cases.' });
    }

    let account;
    try {
      account = await getEconomyData(client, interaction.guildId, interaction.user.id);
    } catch {
      return interaction.editReply({ content: 'Your saved inventory could not be loaded. Nothing was added to the case.' });
    }

    const itemToken = interaction.options.getString('item', true);
    const amount = interaction.options.getInteger('amount') || 1;
    let itemName;
    let metadata = {};
    if (itemToken === CASE_BERRY_TOKEN) {
      itemName = 'Berries';
      if (!Number.isSafeInteger(Number(account.wallet || 0)) || Number(account.wallet || 0) < amount) {
        return interaction.editReply({ content: 'You do not have that many Berries in your wallet.' });
      }
    } else {
      const item = findInventoryEntry(account, itemToken);
      if (!item) return interaction.editReply({ content: 'That item is no longer in your inventory. Choose it again from the list.' });
      if (item.metadata.kind === 'chest' || item.metadata.source === 'player_storage' || item.key.startsWith('owned_chest_')) {
        return interaction.editReply({ content: 'Storage chests cannot be placed inside an item case.' });
      }
      if (amount > item.count) return interaction.editReply({ content: 'You only have ' + item.count + ' × ' + item.name + '.' });
      itemName = item.name;
      metadata = item.metadata || {};
    }

    const depositId = randomUUID();
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('kizicase_confirm:' + depositId).setLabel('Add to case').setStyle(ButtonStyle.Success),
      new ButtonBuilder().setCustomId('kizicase_cancel:' + depositId).setLabel('Cancel').setStyle(ButtonStyle.Secondary),
    );
    const details = [metadata.rarity ? String(metadata.rarity).replaceAll('_', ' ') : '', metadata.category || ''].filter(Boolean).join(' · ');
    await interaction.editReply({
      content: '📦 **Review admin case deposit**\n**' + escapeMarkdown(itemName) + '** × ' + amount +
        (itemToken === CASE_BERRY_TOKEN ? ' (' + formatCurrency(amount) + ')' : '') +
        (details ? '\n' + escapeMarkdown(details) : '') +
        '\nForum post: <#' + post.id + '>\n\nConfirm to remove this quantity from your inventory and make it available for any member to claim.',
      components: [row],
      allowedMentions: { parse: [] },
    });

    const message = await interaction.fetchReply();
    const collector = message.createMessageComponentCollector({
      time: 2 * 60 * 1000,
      max: 1,
      filter: component => component.user.id === interaction.user.id
        && (component.customId === 'kizicase_confirm:' + depositId || component.customId === 'kizicase_cancel:' + depositId),
    });

    collector.on('collect', async component => {
      try {
        await component.deferUpdate();
      } catch (error) {
        logger.warn('Kizicase confirmation interaction was unavailable:', { code: error?.code, message: error?.message });
        return;
      }
      if (component.customId.startsWith('kizicase_cancel:')) {
        await interaction.editReply({ content: 'Case deposit cancelled.', components: [] }).catch(() => {});
        return;
      }

      await interaction.editReply({ content: 'Saving the case deposit…', components: [] });
      try {
        const result = await depositCaseItem(client, {
          guildId: interaction.guildId,
          parentForumId: post.parentId,
          threadId: post.id,
          userId: interaction.user.id,
          username: interaction.user.username,
          itemToken,
          amount,
          depositId,
        });
        const finalText = result.status === 'already_recorded'
          ? 'This deposit was already saved. Your inventory was not charged twice.'
          : '📦 Added **' + escapeMarkdown(result.deposit.itemName) + '** × ' + amount + ' to the case in <#' + post.id + '>. Any member can claim it with `/opencase`.';
        await interaction.editReply({ content: finalText, components: [], allowedMentions: { parse: [] } });
      } catch (error) {
        logger.error('Admin case deposit failed:', { guildId: interaction.guildId, threadId: post.id, error });
        await interaction.editReply({ content: errorText(error), components: [] }).catch(() => {});
      }
    });

    collector.on('end', (_collected, reason) => {
      if (reason === 'time') interaction.editReply({ content: 'This case deposit review expired. Nothing was added.', components: [] }).catch(() => {});
    });
  },
};
