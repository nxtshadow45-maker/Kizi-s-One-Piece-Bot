import { ChannelType, PermissionFlagsBits } from 'discord.js';
import { randomUUID } from 'node:crypto';

const ADMIN_ROLE_ID = '1569144564135235704';
const storageKey = guildId => 'temp:secret-passages:' + guildId;
const discoveryLockKey = (guildId, passageId, userId) =>
  'temp:secret-passage-lock:' + guildId + ':' + passageId + ':' + userId;
const localLocks = new Set();
const channelPermissions = ['ViewChannel', 'SendMessages', 'ReadMessageHistory', 'SendMessagesInThreads'];

export async function loadPassages(client, guildId) {
  const key = storageKey(guildId);
  // A regular get() can quietly return its default when the database is unavailable.
  // That made configured passages look like an empty list and caused stale-ID errors.
  const value = typeof client.db?.getStrict === 'function'
    ? await client.db.getStrict(key, null)
    : await client.db.get(key, null);
  if (value === null || value === undefined) return [];

  let passages = value;
  if (typeof passages === 'string') {
    try {
      passages = JSON.parse(passages);
    } catch {
      throw new Error('Saved Secret Passage data could not be read. No passages were changed.');
    }
  }
  if (!Array.isArray(passages)) {
    throw new Error('Saved Secret Passage data is invalid. No passages were changed.');
  }
  return passages;
}

export async function savePassages(client, guildId, passages) {
  if (!Array.isArray(passages)) throw new TypeError('Secret Passages must be saved as a list.');
  return (await client.db.set(storageKey(guildId), passages)) !== false;
}

async function withPassageWriteLock(client, guildId, operation) {
  if (typeof client.db?.setIfAbsent !== 'function') {
    throw new Error('Passage storage cannot safely coordinate updates. No changes were made.');
  }

  const key = 'cache:secret-passage-write:' + guildId;
  const token = randomUUID();
  const deadline = Date.now() + 10000;
  let acquired = false;
  while (!acquired) {
    const result = await client.db.setIfAbsent(key, token, 30);
    if (result === null) {
      throw new Error('Persistent passage storage is unavailable. No changes were made.');
    }
    acquired = result === true;
    if (acquired) break;
    if (Date.now() >= deadline) {
      throw new Error('Another passage update is still running. Try again in a few seconds.');
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }

  try {
    return await operation();
  } finally {
    const currentOwner = await client.db.get(key, null).catch(() => null);
    if (currentOwner === token) {
      await client.db.delete(key).catch(() => {});
    }
  }
}

export async function mutatePassages(client, guildId, mutator) {
  if (typeof mutator !== 'function') throw new TypeError('Passage update must be a function.');
  return withPassageWriteLock(client, guildId, async () => {
    const passages = await loadPassages(client, guildId);
    const result = await mutator(passages);
    if (result?.save !== false && !await savePassages(client, guildId, passages)) {
      throw new Error('The passage list could not be saved to persistent storage.');
    }
    return result && Object.prototype.hasOwnProperty.call(result, 'value')
      ? result.value
      : result;
  });
}

function isThread(channel) {
  return Boolean(channel?.isThread?.());
}

export async function sourceDescriptor(channel, guild) {
  if (!channel || channel.guildId !== guild.id) throw new Error('Choose a location in this server.');
  if (isThread(channel)) {
    const parent = channel.parent || await guild.channels.fetch(channel.parentId).catch(() => null);
    if (parent?.type !== ChannelType.GuildForum) {
      throw new Error('Only a Forum post/thread can be selected as an individual source.');
    }
    return {
      sourceChannelId: parent.id,
      sourceThreadId: channel.id,
      sourceName: channel.name,
      sourceType: 'Forum post',
      sourceUrl: 'https://discord.com/channels/' + guild.id + '/' + channel.id,
    };
  }
  if (![ChannelType.GuildText, ChannelType.GuildForum].includes(channel.type)) {
    throw new Error('A source must be a regular text channel, Forum, or Forum post.');
  }
  return {
    sourceChannelId: channel.id,
    sourceThreadId: null,
    sourceName: channel.name,
    sourceType: channel.type === ChannelType.GuildForum ? 'Forum' : 'Text channel',
    sourceUrl: 'https://discord.com/channels/' + guild.id + '/' + channel.id,
  };
}

function everyoneDeniedView(channel) {
  const everyone = channel?.guild?.roles?.everyone;
  const effective = everyone ? channel.permissionsFor?.(everyone) : null;
  if (effective) return !effective.has(PermissionFlagsBits.ViewChannel);
  const overwrite = channel?.permissionOverwrites?.cache?.get(channel.guildId);
  return Boolean(overwrite?.deny?.has(PermissionFlagsBits.ViewChannel));
}

export async function destinationDescriptor(channel, guild) {
  if (!channel || channel.guildId !== guild.id) throw new Error('Choose a destination in this server.');
  if (isThread(channel)) {
    if (channel.type !== ChannelType.PublicThread) {
      throw new Error('For an individual thread, select a Forum post. Private text threads are not supported as destinations.');
    }
    const forum = channel.parent || await guild.channels.fetch(channel.parentId).catch(() => null);
    if (forum?.type !== ChannelType.GuildForum || !everyoneDeniedView(forum)) {
      throw new Error('An individual Forum post can only be selected when its parent Forum is private. Discord access applies to the entire Forum, including its other posts.');
    }
    return {
      destinationChannelId: forum.id,
      destinationThreadId: channel.id,
      destinationName: channel.name,
      destinationType: 'Forum post (whole parent Forum)',
      destinationUrl: 'https://discord.com/channels/' + guild.id + '/' + channel.id,
      privacyNote: 'Unlocking this post grants access to its entire private parent Forum and all posts in it.',
    };
  }
  if (![ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum, ChannelType.GuildCategory].includes(channel.type)) {
    throw new Error('Choose a private category, text channel, Forum, or Forum post as the destination.');
  }
  if (!everyoneDeniedView(channel)) {
    throw new Error('The destination must be private: @everyone must be denied View Channel.');
  }
  const destinationType = channel.type === ChannelType.GuildCategory
    ? 'Private category'
    : channel.type === ChannelType.GuildForum
      ? 'Private Forum'
      : 'Private text channel';
  return {
    destinationChannelId: channel.id,
    destinationThreadId: null,
    destinationName: channel.name,
    destinationType,
    destinationUrl: 'https://discord.com/channels/' + guild.id + '/' + channel.id,
    privacyNote: channel.type === ChannelType.GuildForum
      ? 'Access is granted to the whole Forum and all of its posts.'
      : '',
  };
}

export function buildPassage(source, destination, previous = null) {
  return {
    id: previous?.id || 'passage-' + randomUUID(),
    sourceChannelId: source.sourceChannelId,
    sourceThreadId: source.sourceThreadId,
    sourceName: source.sourceName,
    sourceType: source.sourceType,
    sourceUrl: source.sourceUrl,
    destinationChannelId: destination.destinationChannelId,
    destinationThreadId: destination.destinationThreadId,
    destinationName: destination.destinationName,
    destinationType: destination.destinationType,
    destinationUrl: destination.destinationUrl,
    privacyNote: destination.privacyNote || '',
    enabled: previous?.enabled ?? true,
    discoveries: Array.isArray(previous?.discoveries) ? previous.discoveries : [],
    createdAt: previous?.createdAt || Date.now(),
    updatedAt: Date.now(),
  };
}

export async function createPrivateDestination(guild, client, name, parent = null) {
  const cleanName = String(name || '').trim().replace(/[\x00-\x1f]/g, '').slice(0, 90);
  if (!cleanName) throw new Error('Enter a name for the new private text channel.');
  if (parent && (parent.guildId !== guild.id || parent.type !== ChannelType.GuildCategory)) {
    throw new Error('Choose a category in this server, or leave the category option empty.');
  }
  const secretCategory = parent || guild.channels.cache.find(channel =>
    channel.type === ChannelType.GuildCategory && /secret\s*(area|passage)/i.test(channel.name),
  ) || null;
  const botId = guild.members.me?.id || client.user.id;
  return guild.channels.create({
    name: cleanName,
    type: ChannelType.GuildText,
    ...(secretCategory ? { parent: secretCategory.id } : {}),
    permissionOverwrites: [
      { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: ADMIN_ROLE_ID, allow: channelPermissions.map(name => PermissionFlagsBits[name]) },
      { id: botId, allow: channelPermissions.map(name => PermissionFlagsBits[name]) },
    ],
    reason: 'Owner configured a private Secret Passage destination',
  });
}

export function findPassage(passages, passageId) {
  if (passageId === null || passageId === undefined || String(passageId).trim() === '') return null;
  const selectedId = String(passageId);
  return passages.find(passage => passage?.id !== null && passage?.id !== undefined
    && String(passage.id) === selectedId) || null;
}

function sameChannelId(left, right) {
  return left !== null && left !== undefined && right !== null && right !== undefined
    && String(left) === String(right);
}

export function matchPassage(passages, channel) {
  if (!channel || !Array.isArray(passages)) return null;
  if (isThread(channel)) {
    const parentId = channel.parentId || channel.parent?.id || null;
    const exact = passages.find(passage => sameChannelId(passage?.sourceThreadId, channel.id));
    if (exact) return exact;

    return passages.find(passage =>
      !passage?.sourceThreadId && sameChannelId(passage?.sourceChannelId, parentId),
    ) || null;
  }
  return passages.find(passage =>
    !passage?.sourceThreadId && sameChannelId(passage?.sourceChannelId, channel.id),
  ) || null;
}

function checkManageRoles(guild, channel) {
  const botMember = guild.members.me;
  if (!botMember?.permissions?.has(PermissionFlagsBits.ManageRoles)
    || !channel.permissionsFor(botMember)?.has(PermissionFlagsBits.ManageRoles)) {
    throw new Error('The bot needs Manage Roles permission on the destination to grant access.');
  }
}

function accessFields(destination) {
  const base = {
    ViewChannel: true,
    ReadMessageHistory: true,
  };
  if (destination.type === ChannelType.GuildForum || destination.isThread?.()) {
    return { ...base, SendMessagesInThreads: true };
  }
  if (destination.type !== ChannelType.GuildCategory) {
    return { ...base, SendMessages: true, SendMessagesInThreads: true };
  }
  return { ...base, SendMessages: true, SendMessagesInThreads: true };
}

function snapshot(channel, userId) {
  const overwrite = channel.permissionOverwrites.cache.get(userId);
  return {
    existed: Boolean(overwrite),
    values: Object.fromEntries(channelPermissions.map(name => {
      const flag = PermissionFlagsBits[name];
      return [name, overwrite?.allow?.has(flag) ? true : overwrite?.deny?.has(flag) ? false : null];
    })),
  };
}

async function restore(changes) {
  for (const { channel, userId, before } of [...changes].reverse()) {
    if (!before.existed) await channel.permissionOverwrites.delete(userId).catch(() => {});
    else await channel.permissionOverwrites.edit(userId, before.values).catch(() => {});
  }
}

export async function grantPassageAccess(guild, passage, userId) {
  let target = await guild.channels.fetch(passage.destinationChannelId).catch(() => null);
  if (!target) throw new Error('The saved destination has been deleted or is unavailable.');

  if (passage.destinationThreadId) {
    const forum = target;
    if (forum.type !== ChannelType.GuildForum || !everyoneDeniedView(forum)) {
      throw new Error('The destination Forum is no longer private. No access was granted.');
    }
  } else if (![ChannelType.GuildCategory, ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum].includes(target.type)
    || !everyoneDeniedView(target)) {
    throw new Error('The destination is no longer a private supported location. No access was granted.');
  }

  const targets = [target];
  if (target.type === ChannelType.GuildCategory) {
    for (const child of target.children.cache.values()) targets.push(child);
  }
  if (passage.destinationThreadId) {
    const thread = await guild.channels.fetch(passage.destinationThreadId).catch(() => null);
    if (!thread?.isThread?.() || thread.parentId !== target.id) {
      throw new Error('The saved Forum post was deleted or moved. No access was granted.');
    }
  }

  const changes = [];
  try {
    for (const channel of targets) {
      checkManageRoles(guild, channel);
      const before = snapshot(channel, userId);
      changes.push({ channel, userId, before });
      await channel.permissionOverwrites.edit(userId, accessFields(channel), {
        reason: 'Player discovered a configured Secret Passage',
      });
    }
  } catch (error) {
    await restore(changes);
    throw error;
  }
  return async () => restore(changes);
}

export async function recordDiscovery(client, guildId, passageId, userId) {
  return mutatePassages(client, guildId, passages => {
    const passage = findPassage(passages, passageId);
    if (!passage || !passage.enabled) throw new Error('This Secret Passage is no longer active.');
    if (!Array.isArray(passage.discoveries)) passage.discoveries = [];
    if (passage.discoveries.some(discovery => discovery?.userId === userId)) {
      return { value: { passage, alreadyDiscovered: true }, save: false };
    }
    passage.discoveries.push({ userId, discoveredAt: Date.now() });
    passage.updatedAt = Date.now();
    return { value: { passage, alreadyDiscovered: false } };
  });
}

export async function discoverPassage(client, guild, passage, userId) {
  const localKey = guild.id + ':' + passage.id + ':' + userId;
  if (localLocks.has(localKey)) throw new Error('Your discovery is already being processed.');
  localLocks.add(localKey);
  let sharedLock = false;
  let rollback = null;
  try {
    if (client.db?.setIfAbsent) {
      const lockResult = await client.db.setIfAbsent(discoveryLockKey(guild.id, passage.id, userId), true, 30);
      if (lockResult === false) throw new Error('Your discovery is already being processed.');
      sharedLock = lockResult === true;
    }
    const currentPassages = await loadPassages(client, guild.id);
    const current = findPassage(currentPassages, passage.id);
    if (!current || !current.enabled) throw new Error('This Secret Passage is no longer active.');
    if ((Array.isArray(current.discoveries) ? current.discoveries : []).some(discovery => discovery?.userId === userId)) {
      return { passage: current, alreadyDiscovered: true };
    }
    rollback = await grantPassageAccess(guild, current, userId);
    try {
      const result = await recordDiscovery(client, guild.id, current.id, userId);
      if (result.alreadyDiscovered) await rollback();
      return result;
    } catch (error) {
      await rollback();
      throw error;
    }
  } finally {
    rollback = null;
    localLocks.delete(localKey);
    if (sharedLock) await client.db.delete(discoveryLockKey(guild.id, passage.id, userId)).catch(() => {});
  }
}

export { RESTRICTED_OWNER_ID as SECRET_PASSAGE_OWNER_ID } from './berryRpg.js';
