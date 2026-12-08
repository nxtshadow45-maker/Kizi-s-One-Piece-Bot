import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
} from 'discord.js';
import {
  buildPassage,
  createPrivateDestination,
  destinationDescriptor,
  findPassage,
  loadPassages,
  savePassages,
  sourceDescriptor,
  discoverPassage,
  matchPassage,
  SECRET_PASSAGE_OWNER_ID,
} from '../../services/secretUnlocks.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import { logger } from '../../utils/logger.js';

const SOURCE_TYPES = [ChannelType.GuildText, ChannelType.GuildForum, ChannelType.PublicThread];
const DESTINATION_TYPES = [
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildForum,
  ChannelType.GuildCategory,
  ChannelType.PublicThread,
];
const destinationChoices = [
  { name: 'Private text channel', value: 'private_channel' },
  { name: 'Private category', value: 'private_category' },
  { name: 'Private Forum', value: 'private_forum' },
  { name: 'Individual Forum post (grants whole Forum)', value: 'forum_post' },
  { name: 'Create a private text channel', value: 'create_private_channel' },
];
const confirmationComponents = [
  new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('unlock_confirm').setLabel('Confirm').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('unlock_cancel').setLabel('Cancel').setStyle(ButtonStyle.Secondary),
  ),
];

function requestChoice(passage) {
  return ((passage.sourceName || 'Unknown source') + ' → ' + (passage.destinationName || 'Unknown destination')).slice(0, 100);
}

function getPassageId(interaction) {
  return interaction.options.getString('passage');
}

function matchesDestinationType(type, descriptor) {
  if (type === 'private_channel') return descriptor.destinationType === 'Private text channel';
  if (type === 'private_category') return descriptor.destinationType === 'Private category';
  if (type === 'private_forum') return descriptor.destinationType === 'Private Forum';
  if (type === 'forum_post') return descriptor.destinationType === 'Forum post (whole parent Forum)';
  return false;
}

async function sendList(interaction, client, page) {
  const passages = await loadPassages(client, interaction.guildId);
  const pageSize = 10;
  const pageCount = Math.max(1, Math.ceil(passages.length / pageSize));
  const safePage = Math.min(pageCount, Math.max(1, page));
  const pageItems = passages.slice((safePage - 1) * pageSize, safePage * pageSize);
  const fields = [];

  for (const passage of pageItems) {
    const sourceId = passage.sourceThreadId || passage.sourceChannelId;
    const destinationId = passage.destinationThreadId || passage.destinationChannelId;
    const sourceChannel = await interaction.guild.channels.fetch(sourceId).catch(() => null);
    const destinationChannel = await interaction.guild.channels.fetch(destinationId).catch(() => null);
    const sourceName = sourceChannel?.name || ((passage.sourceName || 'Source') + ' (deleted)');
    const destinationName = destinationChannel?.name || ((passage.destinationName || 'Destination') + ' (deleted)');
    fields.push({
      name: 'Passage ' + passage.id,
      value: [
        '**Source:** [' + sourceName + '](https://discord.com/channels/' + interaction.guildId + '/' + sourceId + ') · ' + passage.sourceType,
        '**Destination:** [' + destinationName + '](https://discord.com/channels/' + interaction.guildId + '/' + destinationId + ') · ' + passage.destinationType,
        '**Discoveries:** ' + (passage.discoveries?.length || 0) + ' · **Status:** ' + (passage.enabled ? 'Active' : 'Disabled'),
      ].join('\n'),
      inline: false,
    });
  }

  const embed = new EmbedBuilder()
    .setColor(0x2b2d31)
    .setTitle('⚓ SECRET PASSAGE CONFIGURATION')
    .setDescription(passages.length ? 'Page ' + safePage + ' of ' + pageCount + ' · ' + passages.length + ' configured passage(s).' : 'No Secret Passages are configured.')
    .addFields(fields.length ? fields : [{ name: 'Passages', value: 'None configured.' }]);
  return InteractionHelper.safeEditReply(interaction, { embeds: [embed] });
}

async function confirmAction(interaction, summary, action) {
  await InteractionHelper.safeEditReply(interaction, {
    content: '',
    embeds: [new EmbedBuilder().setColor(0x5865f2).setTitle('Review Secret Passage change').setDescription(summary)],
    components: confirmationComponents,
    allowedMentions: { parse: [] },
  });
  const message = await interaction.fetchReply();
  const confirmation = await message.awaitMessageComponent({
    time: 120000,
    filter: component => component.user.id === interaction.user.id
      && ['unlock_confirm', 'unlock_cancel'].includes(component.customId),
  }).catch(() => null);

  if (!confirmation) {
    return InteractionHelper.safeEditReply(interaction, {
      content: 'The review expired. No Secret Passage changes were made.',
      embeds: [],
      components: [],
    });
  }
  await confirmation.deferUpdate();

  if (confirmation.customId === 'unlock_cancel') {
    return InteractionHelper.safeEditReply(interaction, {
      content: 'Cancelled. No Secret Passage changes were made.',
      embeds: [],
      components: [],
    });
  }

  try {
    const result = await action();
    return InteractionHelper.safeEditReply(interaction, {
      content: result || 'Secret Passage configuration saved.',
      embeds: [],
      components: [],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    return InteractionHelper.safeEditReply(interaction, {
      content: error?.message || 'The Secret Passage change failed. No configuration was saved.',
      embeds: [],
      components: [],
    });
  }
}

async function persistConfiguration(client, guild, existing, sourceInput, destinationType, target, name, parent, enabled) {
  let created = null;
  try {
    const source = sourceInput
      ? await sourceDescriptor(sourceInput, guild)
      : {
          sourceChannelId: existing.sourceChannelId,
          sourceThreadId: existing.sourceThreadId || null,
          sourceName: existing.sourceName,
          sourceType: existing.sourceType,
          sourceUrl: existing.sourceUrl,
        };

    let destination;
    if (destinationType === 'create_private_channel') {
      created = await createPrivateDestination(guild, client, name, parent);
      destination = await destinationDescriptor(created, guild);
    } else if (target) {
      destination = await destinationDescriptor(target, guild);
      if (!matchesDestinationType(destinationType, destination)) {
        throw new Error('The selected destination does not match the destination type.');
      }
    } else if (existing && !destinationType) {
      destination = {
        destinationChannelId: existing.destinationChannelId,
        destinationThreadId: existing.destinationThreadId || null,
        destinationName: existing.destinationName,
        destinationType: existing.destinationType,
        destinationUrl: existing.destinationUrl,
        privacyNote: existing.privacyNote || '',
      };
    } else {
      throw new Error('Select a destination that matches the destination type.');
    }

    const updated = buildPassage(source, destination, existing);
    if (enabled !== null && enabled !== undefined) updated.enabled = enabled;
    const passages = await loadPassages(client, guild.id);
    const index = existing ? passages.findIndex(passage => passage.id === existing.id) : -1;
    const duplicateSource = passages.find((passage, passageIndex) => passageIndex !== index
      && passage.sourceChannelId === updated.sourceChannelId
      && (passage.sourceThreadId || null) === (updated.sourceThreadId || null));
    if (duplicateSource) throw new Error('That source location already has a configured passage. Edit the existing passage instead.');
    if (index >= 0) passages[index] = updated;
    else passages.push(updated);
    if (!await savePassages(client, guild.id, passages)) {
      throw new Error('The passage could not be saved to persistent storage.');
    }
    return { updated, created };
  } catch (error) {
    if (created) await created.delete('Secret Passage config could not be saved').catch(() => {});
    throw error;
  }
}

async function executeDiscovery(interaction, client) {
  if (interaction.user.bot) {
    return interaction.reply({ content: 'Bots cannot discover Secret Passages.', flags: MessageFlags.Ephemeral });
  }
  if (!await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral })) return;
  const channelUrl = passage => 'https://discord.com/channels/' + interaction.guildId + '/' + (passage.destinationThreadId || passage.destinationChannelId);

  try {
    const passages = await loadPassages(client, interaction.guildId);
    const passage = matchPassage(passages, interaction.channel);
    if (!passage || !passage.enabled) {
      return InteractionHelper.safeEditReply(interaction, {
        content: '**🔍 No Secret Passage Found**\nThere doesn’t appear to be anything unusual about this location.\n\nThere are no configured secret passages here.',
      });
    }
    if ((passage.discoveries || []).some(discovery => discovery.userId === interaction.user.id)) {
      return InteractionHelper.safeEditReply(interaction, {
        content: '**🔓 You already discovered this passage.**\n[Enter ' + passage.destinationName + '](' + channelUrl(passage) + ')',
        allowedMentions: { parse: [] },
      });
    }

    const result = await discoverPassage(client, interaction.guild, passage, interaction.user.id);
    const link = channelUrl(result.passage);
    if (result.alreadyDiscovered) {
      return InteractionHelper.safeEditReply(interaction, {
        content: '**🔓 You already discovered this passage.**\n[Enter ' + result.passage.destinationName + '](' + link + ')',
        allowedMentions: { parse: [] },
      });
    }

    const discoveryNumber = result.passage.discoveries.length;
    const destinationNote = result.passage.privacyNote ? '\n\nℹ️ ' + result.passage.privacyNote : '';
    await InteractionHelper.safeEditReply(interaction, {
      content: '**🔓 Hidden Passage Discovered!**\nYour exploration has revealed a hidden passage.\n\nYou have discovered: **' +
        result.passage.destinationName + '**\nYou have been granted access to the location.\n\n[Enter Location](' +
        link + ')' + destinationNote,
      allowedMentions: { parse: [] },
    });

    try {
      const owner = await client.users.fetch(SECRET_PASSAGE_OWNER_ID);
      const sourceId = result.passage.sourceThreadId || result.passage.sourceChannelId;
      const embed = new EmbedBuilder()
        .setColor(0x2ecc71)
        .setTitle('🔓 SECRET PASSAGE DISCOVERED')
        .setDescription('A player has discovered a configured hidden passage.')
        .addFields(
          { name: 'Player', value: '<@' + interaction.user.id + '> (' + interaction.user.username + ')', inline: false },
          { name: 'Source', value: '[' + result.passage.sourceName + '](https://discord.com/channels/' + interaction.guildId + '/' + sourceId + ')', inline: true },
          { name: 'Destination', value: '[' + result.passage.destinationName + '](' + link + ')', inline: true },
          { name: 'Discovery', value: '#' + discoveryNumber, inline: true },
        )
        .setTimestamp();
      await owner.send({ embeds: [embed], allowedMentions: { users: [interaction.user.id], parse: [] } });
    } catch (error) {
      logger.warn('Secret Passage discovery notification could not be sent to the owner:', error.message);
    }
  } catch (error) {
    return InteractionHelper.safeEditReply(interaction, {
      content: error?.message || 'I could not check this Secret Passage. No access was granted.',
    });
  }
}

export default {
  data: new SlashCommandBuilder()
    .setName('passage')
    .setDescription('Discover and manage Secret Passages.')
    .addSubcommand(sub => sub.setName('discover').setDescription('Search this location for a configured Secret Passage.'))
    .addSubcommand(sub => sub.setName('add').setDescription('Create a Secret Passage relationship.')
      .addChannelOption(option => option.setName('source').setDescription('Text channel, Forum, or specific Forum post').addChannelTypes(...SOURCE_TYPES).setRequired(true))
      .addStringOption(option => option.setName('destination_type').setDescription('Choose the private destination').addChoices(...destinationChoices).setRequired(true))
      .addChannelOption(option => option.setName('destination').setDescription('Existing private destination; omit when creating a channel').addChannelTypes(...DESTINATION_TYPES))
      .addStringOption(option => option.setName('destination_name').setDescription('Name for a newly created private text channel').setMaxLength(90))
      .addChannelOption(option => option.setName('category').setDescription('Optional category for a newly created text channel').addChannelTypes(ChannelType.GuildCategory)))
    .addSubcommand(sub => sub.setName('list').setDescription('View configured passages and discovery counts.')
      .addIntegerOption(option => option.setName('page').setDescription('Page number').setMinValue(1).setMaxValue(1000)))
    .addSubcommand(sub => sub.setName('edit').setDescription('Change a passage location, destination, or status.')
      .addStringOption(option => option.setName('passage').setDescription('Passage to edit').setAutocomplete(true).setRequired(true))
      .addChannelOption(option => option.setName('source').setDescription('New source location').addChannelTypes(...SOURCE_TYPES))
      .addStringOption(option => option.setName('destination_type').setDescription('New destination type').addChoices(...destinationChoices))
      .addChannelOption(option => option.setName('destination').setDescription('Existing private destination').addChannelTypes(...DESTINATION_TYPES))
      .addStringOption(option => option.setName('destination_name').setDescription('Name for a new private text channel').setMaxLength(90))
      .addChannelOption(option => option.setName('category').setDescription('Optional parent category for a new channel').addChannelTypes(ChannelType.GuildCategory))
      .addBooleanOption(option => option.setName('enabled').setDescription('Whether players can discover this passage')))
    .addSubcommand(sub => sub.setName('toggle').setDescription('Enable or disable a configured passage.')
      .addStringOption(option => option.setName('passage').setDescription('Passage to update').setAutocomplete(true).setRequired(true))
      .addBooleanOption(option => option.setName('enabled').setDescription('Enable this passage').setRequired(true)))
    .addSubcommand(sub => sub.setName('delete').setDescription('Delete a configured passage.')
      .addStringOption(option => option.setName('passage').setDescription('Passage to delete').setAutocomplete(true).setRequired(true))),

  async autocomplete(interaction, client) {
    if (interaction.user.id !== SECRET_PASSAGE_OWNER_ID) return interaction.respond([]);
    const passages = await loadPassages(client, interaction.guildId);
    const focused = String(interaction.options.getFocused() || '').toLowerCase();
    return interaction.respond(passages
      .filter(passage => (passage.id + ' ' + passage.sourceName + ' ' + passage.destinationName).toLowerCase().includes(focused))
      .slice(0, 25)
      .map(passage => ({ name: requestChoice(passage), value: passage.id })));
  },

  async execute(interaction, _config, client) {
    if (!interaction.inGuild()) {
      return interaction.reply({ content: 'Use /passage inside the server.', flags: MessageFlags.Ephemeral });
    }
    const action = interaction.options.getSubcommand();
    if (action === 'discover') return executeDiscovery(interaction, client);
    if (interaction.user.id !== SECRET_PASSAGE_OWNER_ID) {
      return interaction.reply({ content: 'Only the configured bot owner can manage passages with /passage.', flags: MessageFlags.Ephemeral });
    }
    if (!await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral })) return;

    try {
      if (action === 'list') {
        return sendList(interaction, client, interaction.options.getInteger('page') || 1);
      }

      const passages = await loadPassages(client, interaction.guildId);
      const passageId = getPassageId(interaction);
      const existing = passageId ? findPassage(passages, passageId) : null;
      if (passageId && !existing) {
        return InteractionHelper.safeEditReply(interaction, { content: 'That Secret Passage no longer exists.' });
      }

      if (action === 'toggle') {
        const enabled = interaction.options.getBoolean('enabled');
        return confirmAction(interaction,
          '**Passage:** ' + existing.sourceName + ' → ' + existing.destinationName + '\n**New status:** ' + (enabled ? 'Active' : 'Disabled'),
          async () => {
            const current = await loadPassages(client, interaction.guildId);
            const passage = findPassage(current, passageId);
            if (!passage) throw new Error('That Secret Passage no longer exists.');
            passage.enabled = enabled;
            passage.updatedAt = Date.now();
            if (!await savePassages(client, interaction.guildId, current)) throw new Error('Could not save the passage status.');
            return 'Passage **' + passage.sourceName + ' → ' + passage.destinationName + '** is now ' + (enabled ? 'active.' : 'disabled.');
          });
      }

      if (action === 'delete') {
        return confirmAction(interaction,
          '**Delete passage:** ' + existing.sourceName + ' → ' + existing.destinationName +
          '\nThis removes the saved relationship and stops future discoveries. Previously granted Discord access is not automatically revoked.',
          async () => {
            const current = await loadPassages(client, interaction.guildId);
            const index = current.findIndex(passage => passage.id === passageId);
            if (index < 0) throw new Error('That Secret Passage no longer exists.');
            const [removed] = current.splice(index, 1);
            if (!await savePassages(client, interaction.guildId, current)) throw new Error('Could not delete the passage from persistent storage.');
            return 'Deleted the Secret Passage relationship for **' + removed.sourceName + '**.';
          });
      }

      if (action === 'add' || action === 'edit') {
        const sourceInput = interaction.options.getChannel('source');
        const destinationType = interaction.options.getString('destination_type');
        const target = interaction.options.getChannel('destination');
        const name = interaction.options.getString('destination_name');
        const parent = interaction.options.getChannel('category');
        const enabledInput = interaction.options.getBoolean('enabled');

        if (action === 'edit' && !sourceInput && !destinationType && !target && !name && !parent && enabledInput === null) {
          return InteractionHelper.safeEditReply(interaction, { content: 'Choose at least one setting to change.' });
        }
        if (action === 'add' && !destinationType) {
          return InteractionHelper.safeEditReply(interaction, { content: 'Choose a destination type.' });
        }
        if ((name || parent) && destinationType !== 'create_private_channel') {
          return InteractionHelper.safeEditReply(interaction, { content: 'destination_name and category are only used with a newly created private text channel.' });
        }
        if (destinationType === 'create_private_channel' && target) {
          return InteractionHelper.safeEditReply(interaction, { content: 'Choose either an existing destination or create a new private channel, not both.' });
        }
        if ((action === 'add' || destinationType) && destinationType === 'create_private_channel' && !name) {
          return InteractionHelper.safeEditReply(interaction, { content: 'Enter destination_name for the new private channel.' });
        }

        const source = sourceInput ? await sourceDescriptor(sourceInput, interaction.guild) : null;
        let previewDestination = null;
        if (target) {
          previewDestination = await destinationDescriptor(target, interaction.guild);
          if (destinationType && !matchesDestinationType(destinationType, previewDestination)) {
            return InteractionHelper.safeEditReply(interaction, { content: 'The selected destination does not match destination_type.' });
          }
        } else if (destinationType && destinationType !== 'create_private_channel') {
          return InteractionHelper.safeEditReply(interaction, { content: 'Select an existing private destination channel.' });
        }
        if (action === 'add' && !source) {
          return InteractionHelper.safeEditReply(interaction, { content: 'Select a source location.' });
        }
        if (action === 'add' && !target && destinationType !== 'create_private_channel') {
          return InteractionHelper.safeEditReply(interaction, { content: 'Select an existing private destination.' });
        }

        const sourceName = source?.sourceName || existing?.sourceName;
        let destinationName = previewDestination?.destinationName || existing?.destinationName;
        let privacyNote = previewDestination?.privacyNote || existing?.privacyNote || '';
        if (destinationType === 'create_private_channel') {
          destinationName = name;
          privacyNote = 'A new private text channel will be created; @everyone will be denied access.';
        }
        const summary = [
          '**Action:** ' + (action === 'add' ? 'Create passage' : 'Edit passage'),
          '**Source:** ' + sourceName + (source?.sourceType ? ' · ' + source.sourceType : ''),
          '**Destination:** ' + destinationName + (previewDestination?.destinationType ? ' · ' + previewDestination.destinationType : ''),
          privacyNote ? '**Access note:** ' + privacyNote : '',
          enabledInput !== null ? '**Status:** ' + (enabledInput ? 'Active' : 'Disabled') : '',
          '**Discovery behavior:** each player can discover this passage once. Access is granted only after Discord permissions succeed.',
        ].filter(Boolean).join('\n');

        return confirmAction(interaction, summary, async () => {
          const latest = await loadPassages(client, interaction.guildId);
          const current = existing ? findPassage(latest, passageId) : null;
          if (existing && !current) throw new Error('That Secret Passage no longer exists.');
          let typeForSave = destinationType || undefined;
          if (!typeForSave && target) {
            const descriptor = await destinationDescriptor(target, interaction.guild);
            typeForSave = descriptor.destinationType === 'Private category' ? 'private_category'
              : descriptor.destinationType === 'Private Forum' ? 'private_forum'
                : descriptor.destinationType === 'Forum post (whole parent Forum)' ? 'forum_post' : 'private_channel';
          }
          const result = await persistConfiguration(
            client,
            interaction.guild,
            current,
            sourceInput,
            typeForSave,
            target,
            name,
            parent,
            enabledInput,
          );
          return (action === 'add' ? 'Created' : 'Updated') + ' Secret Passage **' + result.updated.sourceName + ' → ' + result.updated.destinationName + '**.';
        });
      }
    } catch (error) {
      return InteractionHelper.safeEditReply(interaction, {
        content: error?.message || 'The Secret Passage command failed.',
        embeds: [],
        components: [],
      });
    }
  },
};
