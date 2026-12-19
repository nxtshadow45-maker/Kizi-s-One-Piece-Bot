import { ChannelType, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { isStaff } from '../../services/berryRpg.js';
import { isForumPost } from '../../services/berryLootPosts.js';
import { ensureChestNumbers, updateLoot } from '../../services/lootStorage.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

function isGeneratedChest(chest) {
  return chest?.source === 'generatechest' || String(chest?.id || '').startsWith('generated-chest:');
}

function isGeneratedChestMessage(message, botId) {
  if (!message || message.author?.id !== botId) return false;
  return (message.embeds || []).some(embed =>
    /^(COMMON|UNCOMMON|RARE|EPIC|LEGENDARY) TREASURE CHEST$/i.test(embed.title || '')
    && (embed.description || '').includes('A newly generated treasure chest has been placed here.'),
  );
}

async function deleteGeneratedChestMessages(thread, chestEntries, botId, cutoff) {
  const candidates = new Map();
  if (!thread?.messages?.fetch) return { deleted: 0, failed: 0 };

  for (const chest of chestEntries) {
    if (!chest.messageId) continue;
    const message = await thread.messages.fetch(chest.messageId).catch(() => null);
    if (message?.author?.id === botId) candidates.set(message.id, message);
  }

  let before;
  let scannedMessages = 0;
  const maxMessagesToScan = 10000;
  while (scannedMessages < maxMessagesToScan) {
    const limit = Math.min(100, maxMessagesToScan - scannedMessages);
    const page = await thread.messages.fetch({ limit, ...(before ? { before } : {}) }).catch(() => null);
    if (!page?.size) break;

    for (const message of page.values()) {
      if (message.createdTimestamp <= cutoff && isGeneratedChestMessage(message, botId)) candidates.set(message.id, message);
    }
    scannedMessages += page.size;
    const oldestMessage = page.last();
    if (page.size < limit || !oldestMessage?.id || oldestMessage.id === before) break;
    before = oldestMessage.id;
  }

  const results = await Promise.all([...candidates.values()].map(message =>
    message.delete().then(() => true).catch(() => false),
  ));
  return {
    deleted: results.filter(Boolean).length,
    failed: results.filter(result => !result).length,
    scannedMessages,
    scanLimitReached: scannedMessages >= maxMessagesToScan,
  };
}

async function fetchForumThreads(forum) {
  const threads = new Map();
  let archivedScanFailed = false;

  const active = await forum.threads.fetchActive().catch(() => null);
  for (const thread of active?.threads?.values?.() || []) threads.set(thread.id, thread);

  let before;
  for (let pageCount = 0; pageCount < 100; pageCount += 1) {
    const page = await forum.threads.fetchArchived({
      type: 'public',
      limit: 100,
      ...(before ? { before } : {}),
    }).catch(() => null);
    if (!page) {
      archivedScanFailed = true;
      break;
    }
    for (const thread of page.threads.values()) threads.set(thread.id, thread);
    const oldest = page.threads.last();
    if (!page.hasMore || !oldest || oldest.id === before) break;
    before = oldest.id;
    if (pageCount === 99) archivedScanFailed = true;
  }

  return { threads, archivedScanFailed };
}

export default {
  data: new SlashCommandBuilder()
    .setName('clearchests')
    .setDescription('Remove generated chests from a Forum post or all posts in a Forum.')
    .addChannelOption(option => option.setName('location')
      .setDescription('Forum post or parent Forum to clear')
      .addChannelTypes(ChannelType.GuildForum, ChannelType.PublicThread).setRequired(true)),

  async execute(interaction, _config, client) {
    if (!interaction.inGuild() || !isStaff(interaction)) {
      return interaction.reply({ content: 'This command requires the Admin role in a server.', flags: MessageFlags.Ephemeral });
    }
    if (!await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral })) return;
    const location = interaction.options.getChannel('location');
    const isForum = location?.type === ChannelType.GuildForum;
    if (!location || location.guildId !== interaction.guildId || (!isForum && !await isForumPost(location))) {
      return InteractionHelper.safeEditReply(interaction, { content: 'Choose a Forum post or its parent Forum.' });
    }

    const cutoff = Date.now();
    const found = isForum ? await fetchForumThreads(location) : { threads: new Map(), archivedScanFailed: false };
    if (!isForum) found.threads.set(location.id, location);
    try {
      const targets = await updateLoot(client, interaction.guildId, loot => {
        const ids = new Set(found.threads.keys());
        if (isForum) {
          for (const [id, post] of Object.entries(loot.posts)) if (post.parentId === location.id) ids.add(id);
        }
        const removed = [];
        for (const id of ids) {
          const post = loot.posts[id];
          const generated = (post?.chests || []).filter(isGeneratedChest);
          if (generated.length) {
            ensureChestNumbers(post, id);
            post.chests = post.chests.filter(chest => !isGeneratedChest(chest));
            if (!post.chests.length) post.nextChestNumber = 1;
            post.updatedAt = Date.now();
          }
          removed.push({ id, generated });
        }
        return { changed: removed.some(target => target.generated.length), value: removed };
      });
      let records = 0, messages = 0, failed = 0, scanLimit = false;
      for (const { id, generated } of targets) {
        records += generated.length;
        const thread = found.threads.get(id) || await interaction.guild.channels.fetch(id).catch(() => null);
        const result = await deleteGeneratedChestMessages(thread, generated, client.user.id, cutoff);
        messages += result.deleted;
        failed += result.failed;
        scanLimit ||= result.scanLimitReached;
      }
      return InteractionHelper.safeEditReply(interaction, {
        content: 'Cleared ' + records + ' generated chest record(s) and deleted ' + messages + ' chest message(s).' +
          (failed ? ' ' + failed + ' message(s) could not be deleted.' : '') +
          (scanLimit ? ' Some older messages were not scanned.' : '') +
          (found.archivedScanFailed ? ' Some archived posts could not be scanned.' : ''),
      });
    } catch {
      return InteractionHelper.safeEditReply(interaction, { content: 'Could not save the chest cleanup. Please try again.' });
    }
  },
};
