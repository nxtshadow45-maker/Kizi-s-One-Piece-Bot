import { randomUUID } from 'node:crypto';
import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { formatCurrency } from '../../utils/economy.js';
import { adjustBerries, isConfiguredOwner, loadJourneyConfig } from '../../services/berryRpg.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import {
  calculateTravelDuration,
  createBoat,
  formatShip,
  getBoats,
  getShipSpeedMultiplier,
  priceBoat,
  saveBoats,
  SHIP_CLASSES,
  SHIP_QUALITIES,
  CUSTOM_SHIP_PRICE_MIN,
  CUSTOM_SHIP_PRICE_MAX,
} from '../../services/berryShips.js';

const classChoices = Object.entries(SHIP_CLASSES).map(([value, ship]) => ({ name: ship.label, value }));
const qualityChoices = Object.entries(SHIP_QUALITIES).map(([value, quality]) => ({ name: quality.label, value }));
const activeShipyardUsers = new Set();

async function acquireFleetLock(client, guildId, userId) {
  const localKey = guildId + ':' + userId;
  if (activeShipyardUsers.has(localKey)) return null;
  activeShipyardUsers.add(localKey);

  const databaseKey = 'cache:shipyard:fleet:' + guildId + ':' + userId;
  const token = randomUUID();
  try {
    const acquired = await client.db.setIfAbsent(databaseKey, token, 120);
    if (acquired !== true) {
      activeShipyardUsers.delete(localKey);
      return null;
    }
    return { localKey, databaseKey, token };
  } catch (error) {
    activeShipyardUsers.delete(localKey);
    throw error;
  }
}

async function releaseFleetLock(client, lock) {
  try {
    if (await client.db.get(lock.databaseKey) === lock.token) {
      await client.db.delete(lock.databaseKey);
    }
  } finally {
    activeShipyardUsers.delete(lock.localKey);
  }
}

function defaultShipName(shipClass, boats) {
  const base = shipClass === 'custom' ? 'Custom Ship' : SHIP_CLASSES[shipClass].label;
  const names = new Set(boats.map(boat => String(boat.name || '').toLowerCase()));
  if (!names.has(base.toLowerCase())) return base;

  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = base + ' ' + suffix;
    if (!names.has(candidate.toLowerCase())) return candidate;
  }
  return base + ' ' + Date.now().toString(36);
}

function buildCatalog() {
  const lines = Object.entries(SHIP_CLASSES).map(([shipClass, ship]) => {
    const qualityPrices = Object.entries(SHIP_QUALITIES).map(([quality, spec]) =>
      '**' + spec.label + ':** ' + formatCurrency(priceBoat(shipClass, quality)),
    );
    return '**' + ship.label.toUpperCase() + '**\n' +
      qualityPrices.map(price => '> ' + price).join('\n');
  });

  return [
    '⚓ **SHIPYARD CATALOG**',
    '',
    ...lines.flatMap((line, index) => index < lines.length - 1 ? [line, ''] : [line]),
    '',
    'Choose /shipyard buy to select a class and quality. Names are optional.',
    'Advanced / Custom base prices can be set from ' +
      formatCurrency(CUSTOM_SHIP_PRICE_MIN) + ' to ' + formatCurrency(CUSTOM_SHIP_PRICE_MAX) +
      '; quality adjusts the final cost.',
  ].join('\n');
}

function addPurchaseOptions(subcommand, includeRecipient = false) {
  subcommand
    .addStringOption(option => option.setName('ship_class')
      .setDescription('Choose Caravel, Brigantine, or Advanced / Custom')
      .addChoices(...classChoices)
      .setRequired(true))
    .addStringOption(option => option.setName('quality')
      .setDescription('Choose Standard, Fast, Damaged, or Special Vessel')
      .addChoices(...qualityChoices)
      .setRequired(true));

  if (includeRecipient) {
    subcommand.addUserOption(option => option.setName('user')
      .setDescription('Member receiving the staff-granted ship')
      .setRequired(true));
  }

  subcommand
    .addStringOption(option => option.setName('name')
      .setDescription('Optional ship name; a unique class-based name is used if blank')
      .setMaxLength(80))
    .addIntegerOption(option => option.setName('price')
      .setDescription('Advanced / Custom base price only; ignored for catalog ships')
      .setMinValue(1)
      .setMaxValue(CUSTOM_SHIP_PRICE_MAX));

  return subcommand;
}

function replyAfterDefer(interaction, content) {
  return InteractionHelper.safeEditReply(interaction, {
    content,
    allowedMentions: { parse: [] },
  });
}

export default {
  data: new SlashCommandBuilder()
    .setName('shipyard')
    .setDescription('Browse, buy, and manage your fleet.')
    .addSubcommand(subcommand => subcommand
      .setName('catalog')
      .setDescription('View ship classes, qualities, and prices'))
    .addSubcommand(subcommand => subcommand
      .setName('boats')
      .setDescription('View your ships and sailing speeds'))
    .addSubcommand(subcommand => addPurchaseOptions(
      subcommand.setName('buy').setDescription('Buy a ship with Berries'),
    ))
    .addSubcommand(subcommand => addPurchaseOptions(
      subcommand.setName('grant').setDescription('Grant a ship to a member (owner only)'),
      true,
    ))
    .addSubcommand(subcommand => subcommand
      .setName('rename')
      .setDescription('Rename one of your ships')
      .addStringOption(option => option.setName('boat')
        .setDescription('Choose one of your ships')
        .setAutocomplete(true)
        .setRequired(true))
      .addStringOption(option => option.setName('name')
        .setDescription('New ship name')
        .setMaxLength(80)
        .setRequired(true)))
    .addSubcommand(subcommand => subcommand
      .setName('delete')
      .setDescription('Remove a ship from your fleet')
      .addStringOption(option => option.setName('boat')
        .setDescription('Choose one of your ships')
        .setAutocomplete(true)
        .setRequired(true))),

  async autocomplete(interaction, client) {
    const focused = interaction.options.getFocused(true);
    if (focused.name !== 'boat') return interaction.respond([]);

    const boats = await getBoats(client, interaction.guildId, interaction.user.id);
    const query = String(focused.value || '').toLowerCase();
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
        content: 'Use the shipyard in a server.',
        flags: MessageFlags.Ephemeral,
      });
    }

    const action = interaction.options.getSubcommand();
    if (action === 'grant' && !isConfiguredOwner(interaction)) {
      return interaction.reply({
        content: 'Only the configured bot owner can use /shipyard grant.',
        flags: MessageFlags.Ephemeral,
      });
    }

    if (!await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral })) {
      return;
    }

    const guildId = interaction.guildId;

    if (action === 'catalog') {
      return replyAfterDefer(interaction, buildCatalog());
    }

    if (action === 'boats') {
      const boats = await getBoats(client, guildId, interaction.user.id);
      if (!boats.length) {
        return replyAfterDefer(interaction, '🚢 Your fleet is empty. Run /shipyard catalog to browse ships.');
      }

      const journeyConfig = await loadJourneyConfig(client, guildId);
      const entries = boats.map(boat => {
        const travelSeconds = Math.ceil(calculateTravelDuration(journeyConfig.durationMinutes, boat) / 1000);
        const speed = getShipSpeedMultiplier(boat);
        const payment = Number(boat.price) > 0 ? 'Purchased for ' + formatCurrency(boat.price) : 'Granted to your fleet';
        return '• ' + formatShip(boat) +
          '\n  ' + speed.toFixed(2) + '× base speed • about ' + travelSeconds +
          ' seconds per island trip • ' + payment;
      });
      return replyAfterDefer(interaction, '🚢 **Your Fleet**\n' + entries.join('\n'));
    }

    if (action === 'buy' || action === 'grant') {
      const shipClass = interaction.options.getString('ship_class');
      const quality = interaction.options.getString('quality');
      const requestedName = String(interaction.options.getString('name') || '').trim().slice(0, 80);
      const customPrice = interaction.options.getInteger('price');
      const recipient = action === 'grant' ? interaction.options.getUser('user') : interaction.user;

      if (!shipClass || !quality || !recipient || recipient.bot) {
        return replyAfterDefer(interaction, 'Choose a valid ship class and quality. Ships can only be assigned to people.');
      }

      if (action === 'grant' && client.db?.getStatus?.()?.isDegraded) {
        return replyAfterDefer(interaction,
          'Fleet storage is currently temporary, so I cannot safely grant a ship yet. Ask an Admin to restore the database, then try again.',
        );
      }

      let price;
      try {
        price = priceBoat(shipClass, quality, customPrice);
      } catch (error) {
        return replyAfterDefer(interaction, error.message);
      }

      const fleetLock = await acquireFleetLock(client, guildId, recipient.id).catch(() => null);
      if (!fleetLock) {
        return replyAfterDefer(interaction, 'That member’s fleet is being updated or the fleet lock is unavailable. Wait a moment and try again.');
      }
      let debited = false;
      let newBalance = null;
      let shipSaveStarted = false;
      let createdBoatId = null;
      let boatsBefore = [];
      try {
        boatsBefore = await getBoats(client, guildId, recipient.id);
        const name = requestedName || defaultShipName(shipClass, boatsBefore);
        if (boatsBefore.some(boat => String(boat.name || '').toLowerCase() === name.toLowerCase())) {
          return replyAfterDefer(interaction, 'You already have a ship with that name. Choose another name or leave it blank for a unique default.');
        }

        const boat = createBoat({
          name,
          shipClass,
          quality,
          price: action === 'buy' ? price : 0,
        });
        createdBoatId = boat.id;
        const boatsAfter = [...boatsBefore, boat];

        if (action === 'buy') {
          newBalance = await adjustBerries(client, guildId, recipient.id, -price);
          debited = true;
        }

        shipSaveStarted = true;
        await saveBoats(client, guildId, recipient.id, boatsAfter);
        const savedBoats = await getBoats(client, guildId, recipient.id);
        if (!savedBoats.some(savedBoat => savedBoat.id === boat.id)) {
          throw new Error('The ship was not confirmed in your saved fleet.');
        }

        const costText = action === 'buy'
          ? ' for ' + formatCurrency(price)
          : ' (granted by staff)';
        const nameNote = requestedName ? '' : ' We gave it the unique name **' + boat.name + '**.';
        const priceNote = action === 'buy' && shipClass !== 'custom' && customPrice !== null
          ? ' The custom-price field was ignored; the catalog price was used.'
          : '';
        const balanceNote = action === 'buy'
          ? '\nRemaining wallet: ' + formatCurrency(newBalance)
          : '';
        const title = action === 'buy' ? 'Ship purchased!' : 'Ship granted!';
        const grantUseNote = action === 'grant'
          ? ' They can view it with /boat fleet and select it in /boat start.'
          : '';
        return replyAfterDefer(interaction,
          '⚓ **' + title + '**\n' + recipient.toString() + ' now owns ' +
          formatShip(boat) + costText + '.' + nameNote + priceNote + balanceNote + grantUseNote,
        );
      } catch (error) {
        let rollbackFailed = false;
        if (shipSaveStarted) {
          try {
            await saveBoats(client, guildId, recipient.id, boatsBefore);
            const restoredBoats = await getBoats(client, guildId, recipient.id);
            if (createdBoatId && restoredBoats.some(savedBoat => savedBoat.id === createdBoatId)) {
              rollbackFailed = true;
            }
          } catch {
            rollbackFailed = true;
          }
        }
        if (debited && !rollbackFailed) {
          await adjustBerries(client, guildId, recipient.id, price).catch(() => {
            rollbackFailed = true;
          });
        }
        if (action === 'buy' && !debited && error.message === 'Not enough berries for this purchase.') {
          return replyAfterDefer(interaction,
            'You need ' + formatCurrency(price) + ' in your wallet to buy this ship. No Berries were deducted.',
          );
        }
        const detail = rollbackFailed
          ? ' A rollback could not be confirmed; please ask an Admin to check your fleet and Berry balance before retrying.'
          : ' No charge should remain.';
        return replyAfterDefer(interaction,
          (action === 'buy' ? 'The purchase' : 'The ship grant') +
          ' could not be completed.' + detail,
        );
      } finally {
        await releaseFleetLock(client, fleetLock).catch(() => {});
      }
    }

    if (action !== 'rename' && action !== 'delete') {
      return replyAfterDefer(interaction, 'Choose a shipyard action.');
    }

    const fleetLock = await acquireFleetLock(client, guildId, interaction.user.id).catch(() => null);
    if (!fleetLock) {
      return replyAfterDefer(interaction, 'Your fleet is being updated or the fleet lock is unavailable. Wait a moment and try again.');
    }

    try {
      const boats = await getBoats(client, guildId, interaction.user.id);
      const boatId = interaction.options.getString('boat');
      const index = boats.findIndex(boat => String(boat.id) === boatId || String(boat.name || '').toLowerCase() === String(boatId).toLowerCase());
      if (index < 0) {
        return replyAfterDefer(interaction, 'That ship is not in your current fleet. Run /boat fleet to see your saved ships, then try again.');
      }

      if (action === 'rename') {
        const name = String(interaction.options.getString('name') || '').trim().slice(0, 80);
        if (!name) return replyAfterDefer(interaction, 'Enter the ship’s new name.');
        if (boats.some((boat, boatIndex) =>
          boatIndex !== index && String(boat.name || '').toLowerCase() === name.toLowerCase()
        )) {
          return replyAfterDefer(interaction, 'You already have a ship with that name.');
        }
        boats[index].name = name;
        await saveBoats(client, guildId, interaction.user.id, boats);
        return replyAfterDefer(interaction, '🚢 Renamed your ship to **' + name + '**.');
      }

      boats.splice(index, 1);
      await saveBoats(client, guildId, interaction.user.id, boats);
      return replyAfterDefer(interaction, '🗑️ Removed that ship from your fleet.');
    } finally {
      await releaseFleetLock(client, fleetLock).catch(() => {});
    }
  },
};
