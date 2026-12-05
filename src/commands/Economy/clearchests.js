import { ChannelType, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { isStaff, loadLoot } from '../../services/berryRpg.js';
import { isForumPost, saveLootPostConfig } from '../../services/berryLootPosts.js';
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

async function deleteGeneratedChestMessages(thread, chestEntries, botId) {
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
      if (isGeneratedChestMessage(message, botId)) candidates.set(message.id, message);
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

export default {
  data: new SlashCommandBuilder()
    .setName('clearchests')
    .setDescription('Remove generated chest loot from a Forum post or an entire Forum.')
    .addChannelOption(option => option.setName('location')
      .setDescription('Choose a Forum post or its parent Forum channel')
      .addChannelTypes(ChannelType.GuildForum, ChannelType.PublicThread)
      .setRequired(true)),

  async execute(interaction, _config, client) {
    if (!interaction.inGuild()) {
      return interaction.reply({
        content: 'Use this command inside a server.',
        flags: MessageFlags.Ephemeral,
      });
    }
    if (!isStaff(interaction)) {
      return interaction.reply({
        content: 'This command requires the Admin role.',
        flags: MessageFlags.Ephemeral,
      });
    }
    if (!await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral })) {
      return;
    }

    const location = interaction.options.getChannel('location');
    if (!location || location.guildId !== interaction.guildId) {
      return InteractionHelper.safeEditReply(interaction, {
        content: 'Choose a Forum channel or Forum post in this server.',
      });
    }

    const isForumChannel = location.type === ChannelType.GuildForum;
    const isPost = await isForumPost(location);
    if (!isForumChannel && !isPost) {
      return InteractionHelper.safeEditReply(interaction, {
        content: 'Choose a Forum channel or a post inside a Forum channel.',
      });
    }

    const loot = await loadLoot(client, interaction.guildId);
    const allPosts = Object.entries(loot.posts || {});
    const targets = isForumChannel
      ? allPosts.filter(([, post]) => post?.parentId === location.id)
      : [[location.id, loot.posts?.[location.id] || {
        name: location.name,
        parentId: location.parentId,
        chests: [],
      }]];

    if (!targets.length) {
      return InteractionHelper.safeEditReply(interaction, {
        content: 'No chest records are saved in that Forum yet.',
      });
    }

    let removedChestCount = 0;
    const threadsToClean = [];
    for (const [threadId, post] of targets) {
      const chests = Array.isArray(post.chests) ? post.chests : [];
      const generated = chests.filter(isGeneratedChest);
      removedChestCount += generated.length;
      post.chests = chests.filter(chest => !isGeneratedChest(chest));
      post.updatedAt = Date.now();
      threadsToClean.push({ threadId, generated });
    }

    if (removedChestCount > 0 && await saveLootPostConfig(client, interaction.guildId, loot) === false) {
      return InteractionHelper.safeEditReply(interaction, {
        content: 'I could not save the cleanup, so no generated chest data was removed.',
      });
    }

    let deletedMessages = 0;
    let failedMessageDeletes = 0;
  let scanLimitReached = false;
    for (const { threadId, generated } of threadsToClean) {
      const thread = isPost && threadId === location.id
        ? location
        : await interaction.guild.channels.fetch(threadId).catch(() => null);
      const result = await deleteGeneratedChestMessages(thread, generated, client.user.id);
      deletedMessages += result.deleted;
      failedMessageDeletes += result.failed;
      scanLimitReached ||= result.scanLimitReached;
    }

    if (removedChestCount === 0 && deletedMessages === 0) {
      return InteractionHelper.safeEditReply(interaction, {
        content: 'No generated chests were found in that ' + (isForumChannel ? 'Forum.' : 'post.'),
      });
    }

    const message = 'Cleared ' + removedChestCount + ' generated chest record(s) and deleted ' +
      deletedMessages + ' chest message(s).' +
      (failedMessageDeletes ? ' ' + failedMessageDeletes + ' message(s) could not be deleted; the loot records are still cleared.' : '') +
      (scanLimitReached ? ' A post had more than 10,000 messages, so older messages were not scanned.' : '');
    return InteractionHelper.safeEditReply(interaction, { content: message });
  },
};
