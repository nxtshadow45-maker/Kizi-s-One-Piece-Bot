import { randomUUID } from 'node:crypto';
import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
  SlashCommandBuilder,
  escapeMarkdown,
} from 'discord.js';
import { getEconomyDataForAutocomplete, getEconomyData, formatCurrency } from '../../utils/economy.js';
import { inventoryEntries, findInventoryEntry, inventoryToken } from '../../services/berryInventory.js';
import { CASE_BERRY_TOKEN, depositCaseItem } from '../../services/caseDrops.js';
import { isForumPost } from '../../services/berryLootPosts.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

function depositErrorMessage(error) {
  const message = String(error?.message || '');
  if (/^(Choose a valid|You do not have|You only have|That item is no longer|That quantity is no longer|Storage chests cannot)/i.test(message)) {
    return message;
  }
  return 'The deposit could not be saved. Your inventory was not changed. Please try again.';
}

export default {
  data: new SlashCommandBuilder()
    .setName('kizidrop')
    .setDescription('Deposit an inventory item or Berries into this Forum post’s case.')
    .addStringOption(option => option.setName('item')
      .setDescription('Choose an item or Berries from your inventory')
      .setRequired(true)
      .setAutocomplete(true))
    .addIntegerOption(option => option.setName('amount')
      .setDescription('How many items or Berries to deposit (defaults to 1)')
      .setMinValue(1)
      .setMaxValue(2147483647)),

  async autocomplete(interaction, client) {
    if (!await isForumPost(interaction.channel)) return interaction.respond([]);
    try {
      const account = await getEconomyDataForAutocomplete(client, interaction.guildId, interaction.user.id);
      const focused = String(interaction.options.getFocused() || '').toLowerCase();
      const showBerries = account.wallet > 0 && 'berries'.includes(focused);
      const items = inventoryEntries(account)
        .filter(item => item.metadata.kind !== 'chest'
          && item.metadata.source !== 'player_storage'
          && !item.key.startsWith('owned_chest_')
          && item.name.toLowerCase().includes(focused))
        .slice(0, showBerries ? 24 : 25)
        .map(item => ({
          name: (item.name + ' × ' + item.count).slice(0, 100),
          value: inventoryToken(item.key),
        }));
      if (showBerries) {
        items.push({
          name: ('Berries — ' + formatCurrency(account.wallet)).slice(0, 100),
          value: CASE_BERRY_TOKEN,
        });
      }
      return interaction.respond(items.slice(0, 25));
    } catch (error) {
      logger.warn('Kizidrop autocomplete could not load saved inventory:', { error: error.message });
      return interaction.respond([]);
    }
  },

  async execute(interaction, _config, client) {
    if (!interaction.deferred && !await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral })) return;
    if (!await isForumPost(interaction.channel)) {
      return interaction.editReply({
        content: '❌ **Invalid Location**\nYou can only deposit items into cases inside designated Forum posts.',
        flags: MessageFlags.Ephemeral,
      });
    }

    let account;
    try {
      account = await getEconomyData(client, interaction.guildId, interaction.user.id);
    } catch {
      return interaction.editReply({
        content: 'Your inventory could not be loaded right now. Nothing was deposited; please try again shortly.',
        flags: MessageFlags.Ephemeral,
      });
    }

    const itemToken = interaction.options.getString('item');
    const amount = interaction.options.getInteger('amount') || 1;
    let itemName;
    let available;

    if (itemToken === CASE_BERRY_TOKEN) {
      itemName = 'Berries';
      available = Number(account.wallet || 0);
      if (!Number.isSafeInteger(available) || available < amount) {
        return interaction.editReply({
          content: 'You do not have that many Berries in your wallet.',
          flags: MessageFlags.Ephemeral,
        });
      }
    } else {
      const item = findInventoryEntry(account, itemToken);
      if (!item) {
        return interaction.editReply({
          content: 'That item is no longer in your inventory. Select it again from the item list.',
          flags: MessageFlags.Ephemeral,
        });
      }
      if (item.metadata.kind === 'chest' || item.metadata.source === 'player_storage' || item.key.startsWith('owned_chest_')) {
        return interaction.editReply({
          content: 'Storage chests cannot be put inside an item case.',
          flags: MessageFlags.Ephemeral,
        });
      }
      itemName = item.name;
      available = item.count;
      if (amount > available) {
        return interaction.editReply({
          content: 'You only have ' + available + ' × ' + item.name + '.',
          flags: MessageFlags.Ephemeral,
        });
      }
    }

    const metadata = itemToken === CASE_BERRY_TOKEN ? {} : findInventoryEntry(account, itemToken)?.metadata || {};
    const details = [
      metadata.rarity ? String(metadata.rarity).replaceAll('_', ' ') : '',
      metadata.category || '',
    ].filter(Boolean).join(' · ');
    const depositId = randomUUID();
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId('kizidrop_confirm:' + depositId)
        .setLabel('Confirm deposit')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId('kizidrop_cancel:' + depositId)
        .setLabel('Cancel')
        .setStyle(ButtonStyle.Secondary),
    );

    await interaction.editReply({
      content: '📦 **Review case deposit**\n' +
        '**' + escapeMarkdown(itemName) + '** × ' + amount +
        (itemToken === CASE_BERRY_TOKEN ? ' (' + formatCurrency(amount) + ')' : '') +
        (details ? '\n' + escapeMarkdown(details) : '') +
        '\nForum post: <#' + interaction.channel.id + '>\n\nConfirm to remove this quantity from your inventory and add it to this post’s case.',
      components: [row],
      flags: MessageFlags.Ephemeral,
      allowedMentions: { parse: [] },
    });

    const message = await interaction.fetchReply();
    const collector = message.createMessageComponentCollector({
      time: 2 * 60 * 1000,
      max: 1,
      filter: component => component.user.id === interaction.user.id
        && (component.customId === 'kizidrop_confirm:' + depositId
          || component.customId === 'kizidrop_cancel:' + depositId),
    });

    collector.on('collect', async component => {
      try {
        await component.deferUpdate();
      } catch (error) {
        logger.warn('Kizidrop confirmation interaction was unavailable:', { code: error?.code, message: error?.message });
        return;
      }
      if (component.customId.startsWith('kizidrop_cancel:')) {
        return interaction.editReply({ content: 'Deposit cancelled.', components: [] });
      }

      await interaction.editReply({ content: 'Saving your deposit…', components: [] });
      try {
        const result = await depositCaseItem(client, {
          guildId: interaction.guildId,
          parentForumId: interaction.channel.parentId,
          threadId: interaction.channel.id,
          userId: interaction.user.id,
          username: interaction.user.username,
          itemToken,
          amount,
          depositId,
        });
        if (result.status === 'already_recorded') {
          return interaction.editReply({ content: 'This deposit was already recorded. Your inventory was not charged twice.', components: [] });
        }
        return interaction.editReply({
          content: '📦 Deposited **' + escapeMarkdown(result.deposit.itemName) + '** × ' + amount +
            ' into the case for <#' + interaction.channel.id + '>.',
          components: [],
          allowedMentions: { parse: [] },
        });
      } catch (error) {
        logger.error('Case deposit failed:', { guildId: interaction.guildId, threadId: interaction.channel.id, error });
        return interaction.editReply({ content: depositErrorMessage(error), components: [] });
      }
    });

    collector.on('end', (_collected, reason) => {
      if (reason === 'time') {
        interaction.editReply({ content: 'This deposit review expired. Nothing was deposited.', components: [] }).catch(() => {});
      }
    });
  },
};
