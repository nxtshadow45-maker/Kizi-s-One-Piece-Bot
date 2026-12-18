import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } from 'discord.js';
import { createEmbed } from '../utils/embeds.js';
import { formatCurrency } from '../utils/economy.js';
import { inventoryEntries } from './berryInventory.js';

const MAX_ITEMS_PER_PAGE = 20;
const DESCRIPTION_LIMIT = 3700;
const FILTERS = [
  { name: 'All items', value: 'all', emoji: '🎒' },
  { name: 'Weapons', value: 'weapon', emoji: '⚔️' },
  { name: 'Devil Fruits', value: 'devil_fruit', emoji: '🍈' },
  { name: 'Mining finds', value: 'mineral', emoji: '⛏️' },
  { name: 'Secret treasures', value: 'secret', emoji: '🔒' },
  { name: 'Storage chests', value: 'chest', emoji: '📦' },
  { name: 'Other gear', value: 'item', emoji: '🧭' },
];

function getKind(entry) {
  const kind = entry.metadata?.kind;
  return ['weapon', 'devil_fruit', 'mineral', 'secret', 'chest'].includes(kind) ? kind : 'item';
}

function worthLabel(entry) {
  const metadata = entry.metadata || {};
  const worth = metadata.worth;
  if (Number.isSafeInteger(worth) && worth >= 0) {
    const total = worth * entry.count;
    return Number.isSafeInteger(total)
      ? formatCurrency(worth) + ' each · ' + formatCurrency(total) + ' total'
      : formatCurrency(worth) + ' each';
  }
  if (metadata.valueText) return metadata.valueText;
  if (metadata.kind === 'chest') return 'Owned storage chest';
  return 'Value not listed';
}

function itemLine(entry) {
  const metadata = entry.metadata || {};
  const details = [
    metadata.rarity ? String(metadata.rarity).replaceAll('_', ' ') : '',
    metadata.category || '',
  ].filter(Boolean).join(' · ');
  return '• **' + entry.name + '** × ' + entry.count + ' — ' + worthLabel(entry) + (details ? '\n  ' + details : '');
}

export function buildInventoryGui({ user, account, viewerId, targetId, filter = 'all', page = 0 }) {
  const allItems = inventoryEntries(account);
  const filtered = filter === 'all' ? allItems : allItems.filter(item => getKind(item) === filter);
  const baseSections = [
    '💰 **Berry wallet:** ' + formatCurrency(account.wallet || 0),
    account.heldItem?.name
      ? '🗡️ **In hand:** **' + account.heldItem.name + '** — ' + worthLabel({ metadata: account.heldItem.metadata || {}, count: 1 })
      : '🗡️ **In hand:** empty',
    '**Cargo hold — ' + (FILTERS.find(option => option.value === filter)?.name || 'All items') + '**',
  ];
  const baseLength = baseSections.join('\n\n').length + 2;
  const pages = [];
  let currentLines = [];
  let currentLength = baseLength;

  for (const item of filtered) {
    let line = itemLine(item);
    // Keep the complete item name and count if imported metadata is unusually long.
    if (line.length > DESCRIPTION_LIMIT - baseLength) {
      line = '• **' + item.name + '** × ' + item.count;
    }
    const separatorLength = currentLines.length ? 1 : 0;
    if (currentLines.length && (
      currentLines.length >= MAX_ITEMS_PER_PAGE
      || currentLength + separatorLength + line.length > DESCRIPTION_LIMIT - 80
    )) {
      pages.push(currentLines);
      currentLines = [];
      currentLength = baseLength;
    }
    currentLines.push(line);
    currentLength += (currentLines.length > 1 ? 1 : 0) + line.length;
  }
  if (currentLines.length || pages.length === 0) pages.push(currentLines);

  const pageCount = pages.length;
  const safePage = Math.max(0, Math.min(pageCount - 1, Number.isInteger(page) ? page : 0));
  const lines = pages[safePage];
  const sections = [...baseSections, lines.length ? lines.join('\n') : 'Nothing in this section yet.'];
  if (pageCount > 1) sections.push('Page ' + (safePage + 1) + ' of ' + pageCount + ' · ' + filtered.length + ' item stacks.');

  const embed = createEmbed({
    title: 'Grand Line Cargo Hold',
    description: sections.join('\n\n'),
    color: 'economy',
    footer: 'Use the category menu and page buttons to browse your full inventory.'
  }).setAuthor({ name: user.username + ' • Pirate Inventory' })
    .setThumbnail(user.displayAvatarURL());

  const availableKinds = new Set(allItems.map(getKind));
  const options = FILTERS.filter(option => option.value === 'all' || availableKinds.has(option.value))
    .map(option => ({ label: option.name, value: option.value, emoji: option.emoji, default: filter === option.value }));
  const menu = new StringSelectMenuBuilder()
    .setCustomId('inventory_view:' + viewerId + ':' + targetId)
    .setPlaceholder('Browse cargo categories')
    .addOptions(options);
  const components = [new ActionRowBuilder().addComponents(menu)];

  if (pageCount > 1) {
    const previous = new ButtonBuilder()
      .setCustomId('inventory_page:' + viewerId + ':' + targetId + ':' + filter + ':' + (safePage - 1))
      .setLabel('Previous')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(safePage === 0);
    const next = new ButtonBuilder()
      .setCustomId('inventory_page:' + viewerId + ':' + targetId + ':' + filter + ':' + (safePage + 1))
      .setLabel('Next')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(safePage >= pageCount - 1);
    components.push(new ActionRowBuilder().addComponents(previous, next));
  }
  return { embeds: [embed], components };
}
