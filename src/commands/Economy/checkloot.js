import { ChannelType, SlashCommandBuilder } from 'discord.js';
import { buildLootPanel, isForumPost } from '../../services/berryLootPosts.js';

function hasChestData(post) {
  return Array.isArray(post?.chests) && post.chests.length > 0;
}

function findPostsInForum(loot, forumId) {
  return Object.entries(loot?.posts || {})
    .filter(([, post]) => post?.parentId === forumId && hasChestData(post));
}

function postLink(guildId, threadId) {
  return 'https://discord.com/channels/' + guildId + '/' + threadId;
}

function buildForumPostList(guildId, entries) {
  const listed = entries.slice(0, 8).map(([threadId, post]) =>
    '• **[' + (post.name || 'Forum post').slice(0, 60) + '](' + postLink(guildId, threadId) + ')** — ' +
      post.chests.length + ' chest(s)',
  );
  if (entries.length > listed.length) {
    listed.push('• Plus ' + (entries.length - listed.length) + ' more post(s).');
  }
  listed.push('', 'Open a linked post and run /checkloot there, or select that Forum post in the location option.');
  return listed.join('\n');
}

export default {
  data: new SlashCommandBuilder()
    .setName('checkloot')
    .setDescription('Check a Forum post for chests and claim loot.')
    .addChannelOption(option => option.setName('location')
      .setDescription('Select a Forum post or Forum channel (or run this inside the post)')
      .addChannelTypes(ChannelType.GuildForum, ChannelType.PublicThread)),

  async execute(interaction, _config, client) {
    const location = interaction.options.getChannel('location') || interaction.channel;
    if (!location) {
      return interaction.reply({
        content: 'Select a Forum post or Forum channel in the location option.',
        ephemeral: true,
      });
    }

    const isForumChannel = location.type === ChannelType.GuildForum;
    const forumPost = await isForumPost(location);
    if (!isForumChannel && !forumPost) {
      return interaction.reply({
        content: 'Choose a Forum channel or a post inside a Forum channel.',
        ephemeral: true,
      });
    }

    const loot = await client.db.get('berry:loot:' + interaction.guildId, { posts: {} });
    const posts = loot?.posts || {};

    if (isForumChannel) {
      const matches = findPostsInForum(loot, location.id);
      if (matches.length === 0) {
        return interaction.reply({
          content: 'There are no saved chests in the Forum **' + location.name + '** yet.',
        });
      }
      if (matches.length > 1) {
        return interaction.reply({
          content: '**Chest posts in ' + location.name + ':**\n' +
            buildForumPostList(interaction.guildId, matches),
          allowedMentions: { parse: [] },
        });
      }

      const [threadId, post] = matches[0];
      return interaction.reply(buildLootPanel(threadId, post));
    }

    let threadId = location.id;
    let post = posts[threadId];

    // A stored Forum post may have been renamed or recreated. If its exact ID is
    // missing, only use a parent/name match when it uniquely identifies one post.
    if (!post) {
      const matchingPosts = Object.entries(posts).filter(([, candidate]) =>
        candidate?.parentId === location.parentId
        && candidate?.name === location.name
        && hasChestData(candidate),
      );
      if (matchingPosts.length === 1) {
        [threadId, post] = matchingPosts[0];
      } else if (matchingPosts.length > 1) {
        return interaction.reply({
          content: '**More than one saved chest post matches this name.** Choose the Forum channel in location to see all chest posts.',
          ephemeral: true,
        });
      }
    }

    if (!hasChestData(post)) {
      const siblings = findPostsInForum(loot, location.parentId)
        .filter(([savedThreadId]) => savedThreadId !== threadId && savedThreadId !== location.id);
      if (siblings.length === 1) {
        const [savedThreadId, savedPost] = siblings[0];
        return interaction.reply(buildLootPanel(savedThreadId, savedPost));
      }
      if (siblings.length > 1) {
        return interaction.reply({
          content: '**This post is empty, but other posts in this Forum have chests:**\\n' +
            buildForumPostList(interaction.guildId, siblings),
          allowedMentions: { parse: [] },
        });
      }
    }

    if (!post) {
      return interaction.reply({
        content: 'There are no chests configured in **' + location.name + '**.',
      });
    }

    return interaction.reply(buildLootPanel(threadId, post));
  },
};
