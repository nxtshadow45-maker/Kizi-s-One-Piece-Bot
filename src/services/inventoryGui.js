import { ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } from 'discord.js';
import { createEmbed } from '../utils/embeds.js';
import { formatCurrency } from '../utils/economy.js';
import { inventoryEntries } from './berryInventory.js';

const PAGE_SIZE = 20;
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
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.max(0, Math.min(pageCount - 1, Number.isInteger(page) ? page : 0));
  const pageItems = filtered.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);
  const lines = pageItems.map(itemLine);

  const sections = [
    '💰 **Berry wallet:** ' + formatCurrency(account.wallet || 0),
    account.heldItem?.name
      ? '🗡️ **In hand:** **' + account.heldItem.name + '** — ' + worthLabel({ metadata: account.heldItem.metadata || {}, count: 1 })
      : '🗡️ **In hand:** empty'
  ];
  sections.push('**Cargo hold — ' + (FILTERS.find(option => option.value === filter)?.name || 'All items') + '**');
  sections.push(lines.length ? lines.join('\n') : 'Nothing in this section yet.');
  if (pageCount > 1) sections.push('Page ' + (safePage + 1) + ' of ' + pageCount + ' · ' + filtered.length + ' item stacks.');

  const embed = createEmbed({
    title: 'Grand Line Cargo Hold',
    description: sections.join('\n\n').slice(0, 4000),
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
