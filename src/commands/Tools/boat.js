import { ChannelType, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { isStaff, loadJourneyConfig } from '../../services/berryRpg.js';
import { getJourneyProgress, getJourneys, processJourneys, saveJourneys } from '../../services/berryTravel.js';
import {
  calculateTravelDuration,
  formatShip,
  getBoats,
  getShipSpeedMultiplier,
  MAX_TRAVEL_DURATION_MS,
} from '../../services/berryShips.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const JOURNEY_CHANNEL_TYPES = [
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildForum,
  ChannelType.GuildMedia,
  ChannelType.AnnouncementThread,
  ChannelType.PublicThread,
  ChannelType.PrivateThread,
];

function isJourneyLocation(channel, guildId) {
  return Boolean(channel?.guildId === guildId && !channel.isDMBased?.() && (
    channel.type === ChannelType.GuildForum || channel.isThread?.() || channel.isTextBased?.()
  ));
}

function locationName(channel) {
  if (channel.isThread?.()) {
    const parentName = channel.parent?.name || 'Forum';
    return parentName + ' / ' + channel.name;
  }
  return channel.name;
}

function formatDuration(durationMs) {
  const seconds = Math.max(1, Math.ceil(durationMs / 1000));
  if (seconds < 60) return seconds + ' sec';
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;
  return remaining ? minutes + ' min ' + remaining + ' sec' : minutes + ' min';
}

function formatShipTrip(boat, baseMinutes) {
  const speed = getShipSpeedMultiplier(boat);
  const duration = calculateTravelDuration(baseMinutes, boat);
  return formatShip(boat) + ' — ' + speed.toFixed(2) + '× fastest-ship speed, about ' + formatDuration(duration);
}

async function replyAfterDefer(interaction, content) {
  return InteractionHelper.safeEditReply(interaction, {
    content,
    allowedMentions: { parse: [] },
  });
}

export default {
  data: new SlashCommandBuilder()
    .setName('boat')
    .setDescription('Sail with ships from your shipyard fleet.')
    .addSubcommand(subcommand => subcommand
      .setName('start')
      .setDescription('Start a journey with one of your ships')
      .addStringOption(option => option.setName('boat')
        .setDescription('Choose a ship you own')
        .setAutocomplete(true)
        .setRequired(true))
      .addChannelOption(option => option.setName('from')
        .setDescription('Choose a departure channel, Forum, post, or thread')
        .addChannelTypes(...JOURNEY_CHANNEL_TYPES)
        .setRequired(true))
      .addChannelOption(option => option.setName('to')
        .setDescription('Choose a destination channel, Forum, post, or thread')
        .addChannelTypes(...JOURNEY_CHANNEL_TYPES)
        .setRequired(true))
      .addChannelOption(option => option.setName('category')
        .setDescription('Pick the server category that contains your Sailing Forum')
        .addChannelTypes(ChannelType.GuildCategory)
        .setRequired(true))
      .addChannelOption(option => option.setName('forum')
        .setDescription('Pick the Forum where the Sailing Seas post will be created')
        .addChannelTypes(ChannelType.GuildForum)
        .setRequired(true))
      .addStringOption(option => option.setName('crew_name')
        .setDescription('Crew name (choose this or marine_squad)')
        .setMaxLength(85)
        .setRequired(false))
      .addStringOption(option => option.setName('marine_squad')
        .setDescription('Marine squad name (choose this or crew_name)')
        .setMaxLength(85)
        .setRequired(false)))
    .addSubcommand(subcommand => subcommand
      .setName('fleet')
      .setDescription('See your ships and how fast each one sails'))
    .addSubcommand(subcommand => subcommand
      .setName('status')
      .setDescription('Check your current journey'))
    .addSubcommand(subcommand => subcommand
      .setName('confirm')
      .setDescription('Confirm a member’s manual departure (Admin)')
      .addUserOption(option => option.setName('user')
        .setDescription('Member whose departure is waiting for confirmation')
        .setRequired(true))),

  async autocomplete(interaction, client) {
    const focused = interaction.options.getFocused(true);
    if (focused.name !== 'boat') return interaction.respond([]);

    const query = String(focused.value || '').toLowerCase();
    const boats = await getBoats(client, interaction.guildId, interaction.user.id);
    return interaction.respond(boats
      .filter(boat => [boat.name, boat.shipClass, boat.quality, formatShip(boat)]
        .filter(Boolean).join(' ').toLowerCase().includes(query)
        || String(boat.id || '').toLowerCase().startsWith(query))
      .sort((first, second) => Number(second.createdAt || 0) - Number(first.createdAt || 0))
      .slice(0, 25)
      .map(boat => ({ name: formatShip(boat).replaceAll('*', '').slice(0, 100), value: String(boat.id) })));
  },

  async execute(interaction, _config, client) {
    if (!interaction.guild) {
      return interaction.reply({
        content: 'Use this command in a server.',
        flags: MessageFlags.Ephemeral,
      });
    }

    const action = interaction.options.getSubcommand();
    if (action === 'confirm' && !isStaff(interaction)) {
      return interaction.reply({
        content: 'This command requires the Admin role.',
        flags: MessageFlags.Ephemeral,
      });
    }

    if (!await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral })) {
      return;
    }

    const guildId = interaction.guildId;
    const journeys = await getJourneys(client, guildId);

    if (action === 'confirm') {
      const user = interaction.options.getUser('user');
      if (journeys[user.id]?.status !== 'pending') {
        return replyAfterDefer(interaction, 'There is no pending manual departure for that member.');
      }

      journeys[user.id].status = 'traveling';
      journeys[user.id].startedAt = Date.now();
      await saveJourneys(client, guildId, journeys);
      const journey = journeys[user.id];
      const channel = await client.channels.fetch(journey.channelId).catch(() => null);
      if (channel?.isTextBased() && !channel.isDMBased()) {
        await channel.send({
          content: '✅ Staff confirmed <@' + user.id + '>’s departure aboard **' + journey.boatName +
            '** from **' + journey.from + '** to **' + journey.to + '**.',
          allowedMentions: { users: [user.id], parse: [] },
        }).catch(() => {});
      }
      return replyAfterDefer(interaction,
        '✅ Confirmed ' + user.toString() + '’s journey aboard **' + journey.boatName +
        '** from **' + journey.from + '** to **' + journey.to + '**.',
      );
    }

    if (action === 'status') {
      await processJourneys(client, guildId, interaction.user.id);
      const journey = (await getJourneys(client, guildId))[interaction.user.id];
      if (!journey) return replyAfterDefer(interaction, 'You do not have an active journey.');

      const ownedBoats = await getBoats(client, guildId, interaction.user.id);
      const journeyBoat = ownedBoats.find(boat => boat.id === journey.boatId) || {
        name: journey.boatName,
        shipClass: journey.boatClass,
        quality: journey.boatQuality,
      };
      if (journey.status === 'pending') {
        return replyAfterDefer(interaction,
          '⏳ Your departure from **' + journey.from + '** to **' + journey.to +
          '** is waiting for staff confirmation. Ship: ' + formatShip(journeyBoat) + '.',
        );
      }

      const progress = getJourneyProgress(journey);
      const next = Math.min(100, progress + 25);
      const durationMs = Math.min(MAX_TRAVEL_DURATION_MS, Math.max(15000,
        Number(journey.durationMs) || Number(journey.durationMinutes || 3) * 60000,
      ));
      const remainingSeconds = Math.max(0, Math.ceil((durationMs * (1 - progress / 100)) / 1000));
      return replyAfterDefer(interaction,
        '🚢 **' + journey.from + ' → ' + journey.to + '**\n' + formatShip(journeyBoat) +
        '\nProgress: **' + progress + '%**. Next stage at **' + next +
        '%**. Estimated time remaining: ' + formatDuration(remainingSeconds * 1000) + '.',
      );
    }

    if (action === 'fleet') {
      const boats = await getBoats(client, guildId, interaction.user.id);
      if (!boats.length) {
        return replyAfterDefer(interaction, 'Your fleet is empty. Run /shipyard catalog to find a ship.');
      }
      const journeyConfig = await loadJourneyConfig(client, guildId);
      const lines = boats.map(boat => '• ' + formatShipTrip(boat, journeyConfig.durationMinutes));
      return replyAfterDefer(interaction,
        '⚓ **Your Ships**\n' + lines.join('\n') +
        '\n\nChoose one of these ships in /boat start to sail.',
      );
    }

    if (action !== 'start') {
      return replyAfterDefer(interaction, 'Choose a valid boat command.');
    }

    if (journeys[interaction.user.id]) {
      return replyAfterDefer(interaction, 'Finish your current journey before starting another. Journeys cannot be cancelled or skipped.');
    }

    const fromChannel = interaction.options.getChannel('from');
    const toChannel = interaction.options.getChannel('to');
    const boatId = interaction.options.getString('boat');
    const category = interaction.options.getChannel('category');
    const forum = interaction.options.getChannel('forum');
    const crewName = interaction.options.getString('crew_name')?.trim();
    const marineSquadName = interaction.options.getString('marine_squad')?.trim();
    if (!fromChannel || !toChannel || !boatId || !category || !forum) {
      return replyAfterDefer(interaction, 'Choose a ship, both journey locations, and the Sailing Forum and category.');
    }
    if (Boolean(crewName) === Boolean(marineSquadName)) {
      return replyAfterDefer(interaction, 'Enter either a crew name or a Marine Squad name, but not both.');
    }
    const groupType = marineSquadName ? 'Marine Squad' : 'Crew';
    const groupName = marineSquadName || crewName;
    if (category.type !== ChannelType.GuildCategory || category.guildId !== guildId
      || forum.type !== ChannelType.GuildForum || forum.guildId !== guildId || forum.parentId !== category.id) {
      return replyAfterDefer(interaction, 'Choose a Forum inside the category you selected in this server.');
    }
    if (!isJourneyLocation(fromChannel, guildId) || !isJourneyLocation(toChannel, guildId)) {
      return replyAfterDefer(interaction, 'Choose server text channels, Forums, Forum posts, or threads for both journey locations.');
    }
    if (fromChannel.id === toChannel.id) {
      return replyAfterDefer(interaction, 'Choose two different journey locations.');
    }

    const boats = await getBoats(client, guildId, interaction.user.id);
    const boat = boats.find(item => String(item.id) === boatId)
      || boats.find(item => String(item.name || '').toLowerCase() === String(boatId).toLowerCase());
    if (!boat) {
      return replyAfterDefer(interaction, 'You do not own that ship. Use /shipyard buy to get a ship, or /boat fleet to view your fleet.');
    }

    const canonicalFrom = locationName(fromChannel);
    const canonicalTo = locationName(toChannel);
    const cfg = await loadJourneyConfig(client, guildId);
    const durationMs = calculateTravelDuration(cfg.durationMinutes, boat);
    const journey = {
      from: canonicalFrom,
      to: canonicalTo,
      fromChannelId: fromChannel.id,
      toChannelId: toChannel.id,
      boatId: boat.id,
      boatName: boat.name,
      boatClass: boat.shipClass,
      boatQuality: boat.quality,
      crewName: groupName,
      marineSquadName: marineSquadName || null,
      groupType,
      categoryId: category.id,
      forumId: forum.id,
      status: cfg.manualChannelId ? 'pending' : 'traveling',
      progress: 0,
      startedAt: cfg.manualChannelId ? null : Date.now(),
      durationMs,
      durationMinutes: cfg.durationMinutes,
      channelId: null,
      createdAt: Date.now(),
    };

    const sailingPost = await forum.threads.create({
      name: ('Sailing Seas - ' + groupName).slice(0, 100),
      message: {
        content: '🏴‍☠️ **Sailing Seas**\n<@' + interaction.user.id + '>’s ' + groupType.toLowerCase() + ' **' + groupName +
          '** is preparing to sail aboard **' + boat.name + '** from **' + canonicalFrom + '** to **' +
          canonicalTo + '**.\n' +
          (cfg.manualChannelId
            ? '⏳ Waiting for staff to confirm departure. Ship: ' + formatShip(boat) + '.'
            : '⛵ Voyage underway. Ship: ' + formatShip(boat) + '. Travel speed: **' +
              getShipSpeedMultiplier(boat).toFixed(2) + '×**. Estimated trip: **' +
              formatDuration(durationMs) + '**.'),
        allowedMentions: { users: [interaction.user.id], parse: [] },
      },
      reason: 'Create a Sailing Seas voyage log',
    }).catch(() => null);
    if (!sailingPost) {
      return replyAfterDefer(interaction, 'I could not create the Sailing Seas post. Check that I can view and create posts in that Forum.');
    }

    journey.channelId = sailingPost.id;
    journey.sailingPostId = sailingPost.id;
    journeys[interaction.user.id] = journey;
    await saveJourneys(client, guildId, journeys);

    if (cfg.manualChannelId) {
      const channel = await client.channels.fetch(cfg.manualChannelId).catch(() => null);
      const request = '📜 Departure request: <@' + interaction.user.id + '> wants to sail aboard ' +
        formatShip(boat) + ' from **' + canonicalFrom + '** to **' + canonicalTo +
        '**. Sailing log: https://discord.com/channels/' + guildId + '/' +
        sailingPost.id + '. Staff can confirm with /boat confirm user:' + interaction.user.toString() + '.';
      const allowedMentions = { users: [interaction.user.id], parse: [] };
      if (channel?.type === ChannelType.GuildForum && channel.id === forum.id) {
        await sailingPost.send({ content: request, allowedMentions }).catch(() => {});
      } else if (channel?.type === ChannelType.GuildForum) {
        await channel.threads.create({
          name: ('Departure: ' + interaction.user.username + ' — ' + canonicalFrom + ' to ' + canonicalTo).slice(0, 100),
          message: { content: request, allowedMentions },
          reason: 'Create a manual island travel request',
        }).catch(() => {});
      } else if (channel?.isTextBased() && !channel.isDMBased()) {
        await channel.send({ content: request, allowedMentions }).catch(() => {});
      }
      return replyAfterDefer(interaction,
        'Your Sailing Seas post was created. ' + formatShip(boat) +
        ' will travel at ' + getShipSpeedMultiplier(boat).toFixed(2) + '× fastest-ship speed after staff confirms.',
      );
    }

    return replyAfterDefer(interaction,
      'Your Sailing Seas post was created in **' + forum.name + '**. ' + formatShip(boat) +
      ' is sailing at ' + getShipSpeedMultiplier(boat).toFixed(2) + '× fastest-ship speed. Estimated trip: ' +
      formatDuration(durationMs) + '.',
    );
  },
};

