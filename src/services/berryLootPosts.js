import { createHash } from 'node:crypto';
import { ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, escapeMarkdown, MessageFlags, StringSelectMenuBuilder } from 'discord.js';
import { ensureChestNumbers, readLoot } from './lootStorage.js';

const CHESTS_PER_PAGE = 20;
const ITEMS_PER_PAGE = 10;

export async function isForumPost(channel) {
  if (!channel?.isThread?.() || !channel.parentId) return false;
  const parent = channel.parent || await channel.guild?.channels?.fetch(channel.parentId).catch(() => null);
  return parent?.type === ChannelType.GuildForum;
}

export function lootOptionToken(chestId, itemId) {
  return createHash('sha256').update(String(chestId) + '~' + String(itemId)).digest('base64url').slice(0, 20);
}

function preparePost(post, threadId) {
  if (!post) return null;
  ensureChestNumbers(post, threadId);
  for (const chest of post.chests) {
    if (!Array.isArray(chest.items)) chest.items = [];
    for (const [index, item] of chest.items.entries()) {
      if (!item.id) item.id = 'legacy-item:' + chest.number + ':' + (index + 1);
    }
  }
  return post;
}

export function availableLoot(post) {
  const result = [];
  for (const [chestIndex, chest] of (post?.chests || []).entries()) {
    for (const item of chest.items || []) {
      if (Number.isInteger(item.quantity) && item.quantity > 0) result.push({ chest, chestIndex, item });
    }
  }
  return result;
}

function safeName(name) {
  return escapeMarkdown(String(name || 'Unknown').slice(0, 60));
}

function navigation(threadId, chestNumber, page, pageCount) {
  const buttons = [];
  if (chestNumber) {
    buttons.push(new ButtonBuilder().setCustomId('loot_nav:' + threadId + ':0:0')
      .setLabel('All chests').setStyle(ButtonStyle.Secondary));
  }
  if (pageCount > 1) {
    buttons.push(new ButtonBuilder().setCustomId('loot_nav:' + threadId + ':' + chestNumber + ':' + (page - 1))
      .setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(page === 0));
    buttons.push(new ButtonBuilder().setCustomId('loot_nav:' + threadId + ':' + chestNumber + ':' + (page + 1))
      .setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled(page >= pageCount - 1));
  }
  return buttons.length ? [new ActionRowBuilder().addComponents(buttons)] : [];
}

export function buildLootPanel(threadId, rawPost, { chestNumber = 0, page = 0 } = {}) {
  const post = preparePost(rawPost, threadId);
  if (!post?.chests.length) return { content: 'There are no chests in this Forum post.', components: [] };
  const chests = [...post.chests].sort((a, b) => a.number - b.number);
  const selected = chestNumber ? chests.find(chest => chest.number === chestNumber) : null;
  if (chestNumber && !selected) {
    return { content: 'That chest is no longer in this post. Run /checkloot again.', components: [] };
  }

  if (!selected) {
    const pageCount = Math.max(1, Math.ceil(chests.length / CHESTS_PER_PAGE));
    const current = Math.max(0, Math.min(pageCount - 1, Number.isInteger(page) ? page : 0));
    const entries = chests.slice(current * CHESTS_PER_PAGE, (current + 1) * CHESTS_PER_PAGE);
    const lines = ['📦 **' + safeName(post.name) + '** has **' + chests.length + '** chest(s).'];
    for (const chest of entries) {
      const count = (chest.items || []).filter(item => Number.isInteger(item.quantity) && item.quantity > 0).length;
      lines.push('• Chest ' + chest.number + ' · ' + count + ' item stack(s)');
    }
    lines.push('Choose a chest to search.' + (pageCount > 1 ? ' Page ' + (current + 1) + ' of ' + pageCount + '.' : ''));
    const menu = new StringSelectMenuBuilder()
      .setCustomId('loot_browse:' + threadId)
      .setPlaceholder('Choose a chest to search')
      .addOptions(entries.map(chest => ({
        label: ('Chest ' + chest.number + ' — ' + (chest.name || 'Treasure Chest')).slice(0, 100),
        value: String(chest.number),
      })));
    return {
      content: lines.join('\n'),
      components: [new ActionRowBuilder().addComponents(menu), ...navigation(threadId, 0, current, pageCount)],
      allowedMentions: { parse: [] },
    };
  }

  const items = selected.items.filter(item => Number.isInteger(item.quantity) && item.quantity > 0);
  const pageCount = Math.max(1, Math.ceil(items.length / ITEMS_PER_PAGE));
  const current = Math.max(0, Math.min(pageCount - 1, Number.isInteger(page) ? page : 0));
  const entries = items.slice(current * ITEMS_PER_PAGE, (current + 1) * ITEMS_PER_PAGE);
  const lines = ['📦 **Chest ' + selected.number + ' — ' + safeName(selected.name || 'Treasure Chest') + '**'];
  if (!entries.length) lines.push('This chest has been fully looted.');
  for (const item of entries) {
    lines.push('• **' + safeName(item.name) + '**' + (item.kind === 'berry'
      ? ' — ' + item.quantity.toLocaleString() + ' Berries' : ' × ' + item.quantity));
  }
  if (entries.length) lines.push('Choose an item to take. Item stacks give one item per selection.');
  if (pageCount > 1) lines.push('Page ' + (current + 1) + ' of ' + pageCount + '.');
  const components = [];
  if (entries.length) {
    const menu = new StringSelectMenuBuilder()
      .setCustomId('loot_take:' + threadId)
      .setPlaceholder('Choose an item to take')
      .addOptions(entries.map(item => ({
        label: (item.name + (item.kind === 'berry' ? ' — Berries' : ' × ' + item.quantity)).slice(0, 100),
        value: lootOptionToken(selected.id, item.id),
      })));
    components.push(new ActionRowBuilder().addComponents(menu));
  }
  components.push(...navigation(threadId, selected.number, current, pageCount));
  return { content: lines.join('\n'), components, allowedMentions: { parse: [] } };
}

export function respondLootNavigation(interaction, payload) {
  return interaction.message?.flags?.has(MessageFlags.Ephemeral)
    ? interaction.update(payload)
    : interaction.reply({ ...payload, flags: MessageFlags.Ephemeral });
}

export async function loadLootPost(client, guildId, threadId) {
  const loot = await readLoot(client, guildId);
  const post = preparePost(loot.posts?.[threadId] || null, threadId);
  return { loot, post };
}

export function deferLootNavigation(interaction) {
  return interaction.message?.flags?.has(MessageFlags.Ephemeral)
    ? interaction.deferUpdate()
    : interaction.deferReply({ flags: MessageFlags.Ephemeral });
}
