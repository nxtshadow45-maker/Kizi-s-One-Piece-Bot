import { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } from 'discord.js';
import { randomUUID } from 'node:crypto';

const BERRY_EMOJI = '<:Berry:1573798988988031087>';
const PAGE_SIZE = 10;
const SESSION_TTL_SECONDS = 24 * 60 * 60;
const sessionKey = id => 'temp:berry-leaderboard:session:' + id;

function amountText(amount) {
  const value = Number.isFinite(Number(amount)) ? Math.max(0, Math.floor(Number(amount))) : 0;
  return BERRY_EMOJI + ' **' + value.toLocaleString('en-US') + '** Berries';
}

function avatarUrl(member) {
  try {
    return member.user.displayAvatarURL({ extension: 'png', size: 256 });
  } catch {
    return null;
  }
}

function safeName(member) {
  return String(member.displayName || member.user?.username || 'Unknown member')
    .replace(/@everyone|@here/g, '@\u200b' + '')
    .slice(0, 80);
}

export async function collectBerryLeaderboard(client, guild) {
  const [members, balances] = await Promise.all([
    guild.members.fetch(),
    client.db.getEconomyLeaderboard(guild.id),
  ]);
  const memberById = new Map(
    [...members.values()]
      .filter(member => !member.user.bot)
      .map(member => [member.id, member]),
  );
  const seen = new Set();
  const rows = [];

  for (const entry of balances) {
    const userId = String(entry.userId || '');
    const member = memberById.get(userId);
    if (!member || seen.has(userId)) continue;
    seen.add(userId);

    const wallet = Math.max(0, Number(entry.wallet) || 0);
    const bank = Math.max(0, Number(entry.bank) || 0);
    const total = wallet + bank;
    if (!Number.isSafeInteger(total)) continue;

    rows.push({
      userId,
      displayName: safeName(member),
      avatarUrl: avatarUrl(member),
      wallet,
      bank,
      total,
    });
  }

  rows.sort((a, b) =>
    b.total - a.total
    || a.displayName.localeCompare(b.displayName)
    || a.userId.localeCompare(b.userId),
  );

  return { rows, refreshedAt: Date.now() };
}

export function createLeaderboardSession(snapshot, guildId) {
  return {
    id: randomUUID(),
    guildId,
    rows: snapshot.rows,
    refreshedAt: snapshot.refreshedAt,
    page: 0,
    expiresAt: Date.now() + SESSION_TTL_SECONDS * 1000,
  };
}

export async function saveLeaderboardSession(client, session) {
  session.expiresAt = Date.now() + SESSION_TTL_SECONDS * 1000;
  if (!await client.db.set(sessionKey(session.id), session, SESSION_TTL_SECONDS)) {\n    throw new Error('Could not save leaderboard session.');\n  }
}

export async function loadLeaderboardSession(client, id) {
  const session = await client.db.get(sessionKey(id), null);
  if (!session || session.expiresAt <= Date.now()) {
    await client.db.delete(sessionKey(id)).catch(() => {});
    return null;
  }
  return session;
}

export async function deleteLeaderboardSession(client, id) {
  await client.db.delete(sessionKey(id)).catch(() => {});
}

function totalPages(session) {
  return Math.max(1, Math.ceil(session.rows.length / PAGE_SIZE));
}

function footerText(session) {
  return 'Page ' + (session.page + 1) + '/' + totalPages(session)
    + ' • Wallet + bank • Updated <t:' + Math.floor(session.refreshedAt / 1000) + ':R>';
}

function podiumEmbed(row, rank, medal, color) {
  const embed = new EmbedBuilder()
    .setColor(color)
    .setAuthor({
      name: medal + '  #' + rank + '  ' + row.displayName,
      ...(row.avatarUrl ? { iconURL: row.avatarUrl } : {}),
    })
    .setDescription(amountText(row.total))
    .setFooter({ text: rank === 1 ? 'Top wealth • wallet + bank' : 'Berry Wealth Leaderboard' });

  if (row.avatarUrl) {
    if (rank === 1) embed.setImage(row.avatarUrl);
    else embed.setThumbnail(row.avatarUrl);
  }
  return embed;
}

function statisticsFields(rows) {
  const total = rows.reduce((sum, row) => sum + row.total, 0);
  const average = rows.length ? Math.round(total / rows.length) : 0;
  const highest = rows[0]?.total || 0;
  return [
    { name: 'Members ranked', value: rows.length.toLocaleString('en-US'), inline: true },
    { name: 'Total wealth', value: amountText(total), inline: true },
    { name: 'Average', value: amountText(average), inline: true },
    { name: 'Highest', value: amountText(highest), inline: true },
  ];
}

function rankCardEmbed(session, row, rank) {
  const embed = new EmbedBuilder()
    .setColor(0x2B2D31)
    .setAuthor({
      name: '#' + rank + '  ' + row.displayName,
      ...(row.avatarUrl ? { iconURL: row.avatarUrl } : {}),
    })
    .setDescription(amountText(row.total))
    .setFooter({ text: footerText(session) });
  if (row.avatarUrl) embed.setThumbnail(row.avatarUrl);
  return embed;
}

function emptyLeaderboardEmbed(session) {
  return new EmbedBuilder()
    .setColor(0x2B2D31)
    .setTitle('🏆 Berry Wealth Leaderboard')
    .setDescription('No saved Berry balances are available yet.')
    .addFields(statisticsFields(session.rows))
    .setFooter({ text: footerText(session) });
}

export function buildLeaderboardPayload(session) {
  const pageRows = session.page === 0
    ? session.rows.slice(3, PAGE_SIZE)
    : session.rows.slice(session.page * PAGE_SIZE, (session.page + 1) * PAGE_SIZE);
  const embeds = [];

  if (session.page === 0 && session.rows[0]) {
    embeds.push(podiumEmbed(session.rows[0], 1, '🥇', 0xF1C40F));
    if (session.rows[1]) embeds.push(podiumEmbed(session.rows[1], 2, '🥈', 0xBFC7D5));
    if (session.rows[2]) embeds.push(podiumEmbed(session.rows[2], 3, '🥉', 0xCD7F32));
  }

  const firstRank = session.page === 0 ? 4 : session.page * PAGE_SIZE + 1;
  for (const [index, row] of pageRows.entries()) {
    embeds.push(rankCardEmbed(session, row, firstRank + index));
  }
  if (embeds.length === 0) {
    embeds.push(emptyLeaderboardEmbed(session));
  } else {
    embeds[embeds.length - 1].addFields(statisticsFields(session.rows));
  }

  const pages = totalPages(session);
  const button = (action, label, emoji, disabled = false) => new ButtonBuilder()
    .setCustomId('berrylb:' + session.id + ':' + action)
    .setLabel(label)
    .setStyle(ButtonStyle.Secondary)
    .setDisabled(disabled)
    .setEmoji(emoji);

  const navigation = new ActionRowBuilder().addComponents(
    button('first', 'First', '⏮️', session.page === 0),
    button('previous', 'Previous', '◀️', session.page === 0),
    new ButtonBuilder()
      .setCustomId('berrylb:' + session.id + ':page')
      .setLabel((session.page + 1) + ' / ' + pages)
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(true),
    button('next', 'Next', '▶️', session.page >= pages - 1),
    button('last', 'Last', '⏭️', session.page >= pages - 1),
  );
  const actions = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId('berrylb:' + session.id + ':refresh')
      .setLabel('Refresh')
      .setStyle(ButtonStyle.Primary)
      .setEmoji('🔄'),
    new ButtonBuilder()
      .setCustomId('berrylb:' + session.id + ':myrank')
      .setLabel('My Rank')
      .setStyle(ButtonStyle.Success)
      .setEmoji('👤'),
  );

  return { embeds, components: [navigation, actions], allowedMentions: { parse: [] } };
}

export function buildMyRankEmbed(session, user) {
  const index = session.rows.findIndex(row => row.userId === user.id);
  const avatar = (() => {
    try {
      return user.displayAvatarURL({ extension: 'png', size: 256 });
    } catch {
      return null;
    }
  })();
  const name = String(user.globalName || user.username || 'Unknown member').slice(0, 80);
  const embed = new EmbedBuilder()
    .setColor(0x5865F2)
    .setTitle('Your Berry Wealth Rank')
    .setAuthor({ name, ...(avatar ? { iconURL: avatar } : {}) })
    .setFooter({ text: 'Wallet + bank • Updated <t:' + Math.floor(session.refreshedAt / 1000) + ':R>' });
  if (avatar) embed.setThumbnail(avatar);

  if (index < 0) {
    return embed.setDescription(
      'You do not have a saved Berry economy record yet, so you are not ranked. Your balance will appear after you use an economy command.',
    );
  }

  const row = session.rows[index];
  const above = session.rows[index - 1];
  const below = session.rows[index + 1];
  const fields = [
    { name: 'Placement', value: '**#' + (index + 1) + '** of ' + session.rows.length.toLocaleString('en-US'), inline: true },
    { name: 'Members above you', value: (index).toLocaleString('en-US'), inline: true },
    { name: 'Current wealth', value: amountText(row.total), inline: false },
  ];

  if (above) {
    const amountToPass = Math.max(1, above.total - row.total + 1);
    fields.push({
      name: 'To pass #' + index,
      value: amountText(amountToPass) + ' more',
      inline: true,
    });
  } else {
    fields.push({ name: 'Next above you', value: 'You are at the top!', inline: true });
  }
  if (below) {
    fields.push({
      name: 'Ahead of #' + (index + 2),
      value: amountText(row.total - below.total) + ' ahead',
      inline: true,
    });
  } else {
    fields.push({ name: 'Next below you', value: 'You hold the last listed rank.', inline: true });
  }

  return embed
    .setDescription('Your current standing in the server economy.')
    .addFields(fields);
}
