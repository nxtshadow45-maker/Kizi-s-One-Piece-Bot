import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
} from 'discord.js';
import {
  buildPassage,
  createPrivateDestination,
  destinationDescriptor,
  findPassage,
  loadPassages,
  mutatePassages,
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


function passageFingerprint(passage) {
  return JSON.stringify([
    passage?.id == null ? '' : String(passage.id),
    passage?.sourceChannelId || '',
    passage?.sourceThreadId || '',
    passage?.destinationChannelId || '',
    passage?.destinationThreadId || '',
    passage?.sourceName || '',
    passage?.destinationName || '',
    passage?.createdAt || '',
  ]);
}

function buildDeletePicker(passages, page = 0) {
  const pageSize = 25;
  const pageCount = Math.max(1, Math.ceil(passages.length / pageSize));
  const safePage = Math.max(0, Math.min(pageCount - 1, page));
  const start = safePage * pageSize;
  const pageItems = passages.slice(start, start + pageSize);
  const menu = new StringSelectMenuBuilder()
    .setCustomId('passage_delete_select')
    .setPlaceholder('Choose a passage to delete')
    .setMinValues(1)
    .setMaxValues(1)
    .addOptions(pageItems.map((passage, index) => ({
      label: (requestChoice(passage) + ' [' + (passage.id ? String(passage.id).slice(-8) : 'Passage ' + (start + index + 1)) + ']').slice(0, 100),
      description: ('Source: ' + (passage.sourceName || 'Unknown') + ' • Destination: ' + (passage.destinationName || 'Unknown') + ' • ' + (passage.enabled ? 'Active' : 'Disabled')).slice(0, 100),
      value: String(start + index),
    })));
  const controls = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('passage_delete_prev').setLabel('Previous').setStyle(ButtonStyle.Secondary).setDisabled(safePage === 0),
    new ButtonBuilder().setCustomId('passage_delete_next').setLabel('Next').setStyle(ButtonStyle.Secondary).setDisabled(safePage >= pageCount - 1),
    new ButtonBuilder().setCustomId('passage_delete_cancel').setLabel('Cancel').setStyle(ButtonStyle.Danger),
  );
  const embed = new EmbedBuilder()
    .setColor(0x5865f2)
    .setTitle('Delete a Secret Passage')
    .setDescription('Select any configured passage below. The list contains ' + passages.length + ' passage(s), across ' + pageCount + ' page(s).\nPage ' + (safePage + 1) + ' of ' + pageCount + '.');
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(menu), controls], page: safePage };
}

async function sendDeletePicker(interaction, client) {
  const passages = await loadPassages(client, interaction.guildId);
  if (!passages.length) {
    return InteractionHelper.safeEditReply(interaction, { content: 'No Secret Passages are configured.' });
  }

  let page = 0;
  let selectedIndex = null;
  let selectedPassage = null;
  let panel = buildDeletePicker(passages, page);
  await InteractionHelper.safeEditReply(interaction, { content: '', embeds: panel.embeds, components: panel.components });
  const message = await interaction.fetchReply();
  const collector = message.createMessageComponentCollector({
    time: 120000,
    filter: component => component.user.id === interaction.user.id,
  });

  collector.on('collect', async component => {
    try {
      if (component.isStringSelectMenu() && component.customId === 'passage_delete_select') {
        selectedIndex = Number(component.values[0]);
        selectedPassage = Number.isInteger(selectedIndex) ? passages[selectedIndex] : null;
        if (!selectedPassage) {
          await component.update({ content: 'This passage entry is no longer in the list. Run the delete action again.', embeds: [], components: [] });
          collector.stop('stale-selection');
          return;
        }
        const review = new EmbedBuilder()
          .setColor(0xed4245)
          .setTitle('Confirm passage deletion')
          .setDescription(
            '**Source:** ' + (selectedPassage.sourceName || 'Unknown source') +
            '\n**Destination:** ' + (selectedPassage.destinationName || 'Unknown destination') +
            '\n**Status:** ' + (selectedPassage.enabled ? 'Active' : 'Disabled') +
            '\n\nThis removes the saved passage and prevents future discoveries. Previously granted access is not revoked.',
          );
        const buttons = new ActionRowBuilder().addComponents(
          new ButtonBuilder().setCustomId('passage_delete_confirm').setLabel('Delete passage').setStyle(ButtonStyle.Danger),
          new ButtonBuilder().setCustomId('passage_delete_back').setLabel('Back to list').setStyle(ButtonStyle.Secondary),
        );
        await component.update({ content: '', embeds: [review], components: [buttons] });
        return;
      }

      if (component.customId === 'passage_delete_prev' || component.customId === 'passage_delete_next') {
        page += component.customId === 'passage_delete_next' ? 1 : -1;
        panel = buildDeletePicker(passages, page);
        await component.update({ content: '', embeds: panel.embeds, components: panel.components });
        return;
      }

      if (component.customId === 'passage_delete_cancel') {
        await component.update({ content: 'Passage deletion cancelled.', embeds: [], components: [] });
        collector.stop('cancelled');
        return;
      }

      if (component.customId === 'passage_delete_back') {
        selectedIndex = null;
        selectedPassage = null;
        panel = buildDeletePicker(passages, page);
        await component.update({ content: '', embeds: panel.embeds, components: panel.components });
        return;
      }

      if (component.customId === 'passage_delete_confirm') {
        if (!selectedPassage) {
          await component.update({ content: 'Choose a passage from the list first.', embeds: [], components: [] });
          collector.stop('missing-selection');
          return;
        }
        await component.deferUpdate();
        const fingerprint = passageFingerprint(selectedPassage);
        const removed = await mutatePassages(client, interaction.guildId, latest => {
          let index = latest.findIndex(passage => passageFingerprint(passage) === fingerprint);
          if (index < 0 && selectedPassage.id != null) {
            index = latest.findIndex(passage => passage?.id != null && String(passage.id) === String(selectedPassage.id));
          }
          if (index < 0) return { value: null, save: false };
          return { value: latest.splice(index, 1)[0] };
        });
        if (!removed) {
          await InteractionHelper.safeEditReply(interaction, {
            content: 'That saved passage changed while the picker was open, so nothing was deleted. Run the passage delete action again and choose the current entry.',
            embeds: [],
            components: [],
          });
          collector.stop('passage-changed');
          return;
        }
        await InteractionHelper.safeEditReply(interaction, {
          content: 'Deleted **' + (removed.sourceName || 'Unknown source') + ' → ' + (removed.destinationName || 'Unknown destination') + '**.',
          embeds: [],
          components: [],
          allowedMentions: { parse: [] },
        });
        collector.stop('deleted');
      }
    } catch (error) {
      logger.error('Secret Passage delete picker failed:', { guildId: interaction.guildId, error });
      await InteractionHelper.safeEditReply(interaction, {
        content: error?.message || 'The passage list could not be updated. No passage was deleted.',
        embeds: [],
        components: [],
      }).catch(() => {});
      collector.stop('error');
    }
  });

  collector.on('end', (_collected, reason) => {
    if (reason === 'time') {
      InteractionHelper.safeEditReply(interaction, {
        content: 'Passage selection expired. No passage was deleted.',
        embeds: [],
        components: [],
      }).catch(() => {});
    }
  });
}

async function sendList(interaction, client, page, notice = '') {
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
  return InteractionHelper.safeEditReply(interaction, { content: notice, embeds: [embed] });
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
    if (destinationType === 'create_private_channel') {
      created = await createPrivateDestination(guild, client, name, parent);
    }
    const sourceFromInput = sourceInput ? await sourceDescriptor(sourceInput, guild) : null;
    let destinationFromInput = null;
    if (created) {
      destinationFromInput = await destinationDescriptor(created, guild);
    } else if (target) {
      destinationFromInput = await destinationDescriptor(target, guild);
      if (!matchesDestinationType(destinationType, destinationFromInput)) {
        throw new Error('The selected destination does not match the destination type.');
      }
    }

    const updated = await mutatePassages(client, guild.id, passages => {
      const index = existing
        ? passages.findIndex(passage => passage?.id != null && String(passage.id) === String(existing.id))
        : -1;
      if (existing && index < 0) {
        throw new Error('That passage changed while the review was open. Run /passage list and select the current entry again.');
      }
      const current = index >= 0 ? passages[index] : null;
      const source = sourceFromInput || (current && {
        sourceChannelId: current.sourceChannelId,
        sourceThreadId: current.sourceThreadId || null,
        sourceName: current.sourceName,
        sourceType: current.sourceType,
        sourceUrl: current.sourceUrl,
      });
      if (!source) throw new Error('Select a source location.');

      const destination = destinationFromInput || (current && {
        destinationChannelId: current.destinationChannelId,
        destinationThreadId: current.destinationThreadId || null,
        destinationName: current.destinationName,
        destinationType: current.destinationType,
        destinationUrl: current.destinationUrl,
        privacyNote: current.privacyNote || '',
      });
      if (!destination) throw new Error('Select a destination that matches the destination type.');

      const next = buildPassage(source, destination, current);
      if (enabled !== null && enabled !== undefined) next.enabled = enabled;
      const duplicateSource = passages.find((passage, passageIndex) => passageIndex !== index
        && String(passage?.sourceChannelId) === String(next.sourceChannelId)
        && String(passage?.sourceThreadId || '') === String(next.sourceThreadId || ''));
      if (duplicateSource) {
        throw new Error('That source location already has a configured passage. Edit the existing passage instead.');
      }
      if (index >= 0) passages[index] = next;
      else passages.push(next);
      return { value: next };
    });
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
    .addSubcommand(sub => sub.setName('delete').setDescription('Choose a passage from the full list and delete it.')),

  async autocomplete(interaction, client) {
    if (interaction.user.id !== SECRET_PASSAGE_OWNER_ID) return interaction.respond([]);
    const passages = await loadPassages(client, interaction.guildId);
    const focused = String(interaction.options.getFocused() || '').toLowerCase();
    return interaction.respond(passages
      .filter(passage => (passage.id + ' ' + passage.sourceName + ' ' + passage.destinationName).toLowerCase().includes(focused))
      .slice(0, 25)
      .map(passage => ({
        name: (requestChoice(passage) + ' [' + String(passage.id).slice(-8) + ']').slice(0, 100),
        value: String(passage.id),
      })));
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

      if (action === 'delete') return sendDeletePicker(interaction, client);

      const passages = await loadPassages(client, interaction.guildId);
      const passageId = getPassageId(interaction);
      const existing = passageId ? findPassage(passages, passageId) : null;
      if (passageId && !existing) {
        return sendList(
          interaction,
          client,
          1,
          'That passage selection is out of date. Here is the current list; run /passage edit and choose the passage again.',
        );
      }

      if (action === 'toggle') {
        const enabled = interaction.options.getBoolean('enabled');
        return confirmAction(interaction,
          '**Passage:** ' + existing.sourceName + ' → ' + existing.destinationName + '\n**New status:** ' + (enabled ? 'Active' : 'Disabled'),
          async () => {
            const passage = await mutatePassages(client, interaction.guildId, latest => {
              const current = findPassage(latest, passageId);
              if (!current) throw new Error('That passage changed while the command was open. Run /passage list, then select the current entry again.');
              current.enabled = enabled;
              current.updatedAt = Date.now();
              return { value: current };
            });
            return 'Passage **' + passage.sourceName + ' → ' + passage.destinationName + '** is now ' + (enabled ? 'active.' : 'disabled.');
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
          if (existing && !current) throw new Error('That passage changed while the review was open. Run /passage list and select the current entry again.');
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
