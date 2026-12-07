import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { randomUUID } from 'node:crypto';

const storageKey = guildId => 'temp:secret-unlocks:' + guildId;
const pendingStatus = 'pending';
const accessPermissions = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.ReadMessageHistory,
  PermissionFlagsBits.SendMessagesInThreads,
];
const approvalLocks = new Set();

export async function getUnlockRequests(client, guildId) {
  const value = await client.db.get(storageKey(guildId), []);
  return Array.isArray(value) ? value : [];
}

export async function saveUnlockRequests(client, guildId, requests) {
  return (await client.db.set(storageKey(guildId), requests)) !== false;
}

export async function resolveForumPostLink(guild, rawUrl) {
  let url;
  try {
    url = new URL(String(rawUrl || '').trim());
  } catch {
    throw new Error('Enter a valid Discord Forum post link.');
  }

  if (!['discord.com', 'www.discord.com', 'discordapp.com', 'www.discordapp.com'].includes(url.hostname.toLowerCase())) {
    throw new Error('The link must be a Discord channel or Forum post link.');
  }

  const match = url.pathname.match(/^\/channels\/(\d{17,20})\/(\d{17,20})(?:\/\d{17,20})?\/?$/);
  if (!match || match[1] !== guild.id) {
    throw new Error('The link must point to a channel in this server.');
  }

  const thread = await guild.channels.fetch(match[2]).catch(() => null);
  if (!thread?.isThread?.() || !thread.guildId || thread.guildId !== guild.id) {
    throw new Error('That link is not an accessible Forum post in this server.');
  }

  const parent = thread.parent || (thread.parentId
    ? await guild.channels.fetch(thread.parentId).catch(() => null)
    : null);
  if (parent?.type !== ChannelType.GuildForum) {
    throw new Error('That link must point to a post inside a Forum channel.');
  }

  return { thread, parent };
}

export function createUnlockRequest({ user, member, characterName, thread, parent, description }) {
  return {
    id: 'unlock-' + randomUUID(),
    guildId: thread.guildId,
    userId: user.id,
    username: user.username,
    characterName,
    forumPostId: thread.id,
    forumId: parent.id,
    forumName: parent.name,
    forumPostName: thread.name,
    forumUrl: 'https://discord.com/channels/' + thread.guildId + '/' + thread.id,
    description: description || '',
    status: pendingStatus,
    createdAt: Date.now(),
    requesterDisplayName: member?.displayName || user.username,
  };
}

export function pendingUnlocks(requests) {
  return requests.filter(request => request?.status === pendingStatus);
}

export function findUnlock(requests, requestId) {
  return requests.find(request => request?.id === requestId) || null;
}

export function pendingRequestChoiceName(request) {
  return (request.characterName + ' — ' + (request.requesterDisplayName || request.username)).slice(0, 100);
}

function isPrivateDestination(channel) {
  const everyone = channel.permissionOverwrites?.cache?.get(channel.guildId);
  return Boolean(everyone?.deny?.has(PermissionFlagsBits.ViewChannel));
}

function snapshotOverwrite(channel, id) {
  const overwrite = channel.permissionOverwrites.cache.get(id);
  return {
    existed: Boolean(overwrite),
    values: Object.fromEntries(accessPermissions.map(flag => [
      flag,
      overwrite?.allow?.has(flag) ? true : overwrite?.deny?.has(flag) ? false : null,
    ])),
  };
}

async function restoreOverwrites(channel, snapshots) {
  for (const [id, snapshot] of snapshots) {
    if (!snapshot.existed) {
      await channel.permissionOverwrites.delete(id).catch(() => {});
    } else {
      await channel.permissionOverwrites.edit(id, snapshot.values).catch(() => {});
    }
  }
}

async function applyExistingPermissions(client, guild, destination, member) {
  if (!isPrivateDestination(destination)) {
    throw new Error('Choose a private channel, private category, or private Forum. @everyone must be denied View Channel.');
  }

  const botId = guild.members.me?.id || client.user.id;
  const subjects = [member.id, '1569144564135235704', botId];
  const uniqueSubjects = [...new Set(subjects)];
  const snapshots = new Map(uniqueSubjects.map(id => [id, snapshotOverwrite(destination, id)]));
  try {
    for (const id of uniqueSubjects) {
      await destination.permissionOverwrites.edit(id, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true,
        SendMessagesInThreads: true,
      }, { reason: 'Owner approved a Secret Area unlock request' });
    }
  } catch (error) {
    await restoreOverwrites(destination, snapshots);
    throw new Error('Could not update destination permissions. No approval was saved.');
  }
  return async () => restoreOverwrites(destination, snapshots);
}

function privateOverwrites(guild, client, memberId) {
  const botId = guild.members.me?.id || client.user.id;
  return [
    { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: memberId, allow: accessPermissions },
    { id: '1569144564135235704', allow: accessPermissions },
    { id: botId, allow: accessPermissions },
  ];
}

export async function approveUnlock(client, guild, request, options, approverId) {
  if (approvalLocks.has(request.id)) throw new Error('This request is already being processed.');
  approvalLocks.add(request.id);

  let createdResource = null;
  let rollbackPermissions = null;
  try {
    const requests = await getUnlockRequests(client, guild.id);
    const current = findUnlock(requests, request.id);
    if (!current || current.status !== pendingStatus) throw new Error('This request is no longer pending.');

    const member = await guild.members.fetch(current.userId).catch(() => null);
    if (!member || member.user.bot) throw new Error('The requesting member is no longer in this server.');

    let destination;
    if (options.destination === 'existing_channel' || options.destination === 'existing_category' || options.destination === 'existing_forum') {
      destination = options.target;
      if (!destination || destination.guildId !== guild.id) throw new Error('Select a destination channel in this server.');
      const validType = options.destination === 'existing_channel'
        ? [ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(destination.type)
        : options.destination === 'existing_category'
          ? destination.type === ChannelType.GuildCategory
          : destination.type === ChannelType.GuildForum;
      if (!validType) throw new Error('The selected destination does not match the destination type.');
      rollbackPermissions = await applyExistingPermissions(client, guild, destination, member);
    } else {
      const name = String(options.name || '').trim().replace(/[\x00-\x1f]/g, '').slice(0, 90);
      if (!name) throw new Error('Enter a name for the new private destination.');
      if (options.destination === 'create_channel') {
        const parent = options.parent;
        if (parent && (parent.guildId !== guild.id || parent.type !== ChannelType.GuildCategory)) {
          throw new Error('Choose a category in this server, or leave the category option empty.');
        }
        createdResource = await guild.channels.create({
          name,
          type: ChannelType.GuildText,
          ...(parent ? { parent: parent.id } : {}),
          permissionOverwrites: privateOverwrites(guild, client, member.id),
          reason: 'Owner approved a Secret Area unlock request',
        });
      } else if (options.destination === 'create_category') {
        createdResource = await guild.channels.create({
          name,
          type: ChannelType.GuildCategory,
          permissionOverwrites: privateOverwrites(guild, client, member.id),
          reason: 'Owner approved a Secret Area unlock request',
        });
      } else {
        throw new Error('Choose a supported destination type.');
      }
      destination = createdResource;
    }

    const latestRequests = await getUnlockRequests(client, guild.id);
    const latest = findUnlock(latestRequests, request.id);
    if (!latest || latest.status !== pendingStatus) throw new Error('This request is no longer pending.');
    const approvedAt = Date.now();
    Object.assign(latest, {
      status: 'approved',
      destinationId: destination.id,
      destinationName: destination.name,
      destinationType: options.destination,
      approvedBy: approverId,
      approvedAt,
    });
    if (!await saveUnlockRequests(client, guild.id, latestRequests)) {
      throw new Error('Discord access was set, but the request could not be saved. The permission changes were rolled back.');
    }
    return { destination, member, request: latest };
  } catch (error) {
    if (rollbackPermissions) await rollbackPermissions();
    if (createdResource) await createdResource.delete('Secret Area approval could not be saved').catch(() => {});
    throw error;
  } finally {
    approvalLocks.delete(request.id);
  }
}
