import { MessageFlags, SlashCommandBuilder } from 'discord.js';
import { formatCurrency } from '../../utils/economy.js';
import { isConfiguredOwner, loadJourneyConfig } from '../../services/berryRpg.js';
import { loadLootAccount, saveLootAccount } from '../../services/lootStorage.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';
import {
  calculateTravelDuration,
  createBoat,
  formatShip,
  getBoats,
  getShipSpeedMultiplier,
  priceBoat,
  updateBoats,
  boatChoices,
  SHIP_CLASSES,
  SHIP_QUALITIES,
  CUSTOM_SHIP_PRICE_MIN,
  CUSTOM_SHIP_PRICE_MAX,
} from '../../services/berryShips.js';

const classChoices = Object.entries(SHIP_CLASSES).map(([value, ship]) => ({ name: ship.label, value }));
const qualityChoices = Object.entries(SHIP_QUALITIES).map(([value, quality]) => ({ name: quality.label, value }));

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

    return interaction.respond(await boatChoices(interaction, client));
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
      const boats = await getBoats(client, guildId, interaction.user.id).catch(() => null);
      if (!boats) return replyAfterDefer(interaction, 'Fleet storage is temporarily unavailable. Please try again.');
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

      try {
        const result = await updateBoats(client, guildId, recipient.id, async (boats, connection) => {
          const name = requestedName || defaultShipName(shipClass, boats);
          if (boats.some(boat => String(boat.name || '').toLowerCase() === name.toLowerCase())) {
            throw new Error('That member already has a ship with that name. Choose another name.');
          }
          const boat = createBoat({ name, shipClass, quality, price: action === 'buy' ? price : 0 });
          let balance = null;
          if (action === 'buy') {
            const account = await loadLootAccount(connection, guildId, recipient.id);
            if (!Number.isSafeInteger(account.wallet) || account.wallet < price) {
              throw new Error('Not enough berries for this purchase.');
            }
            account.wallet -= price;
            balance = account.wallet;
            await saveLootAccount(connection, guildId, recipient.id, account);
          }
          boats.push(boat);
          return { boat, balance };
        });
        const costText = action === 'buy' ? ' for ' + formatCurrency(price) : ' (granted by staff)';
        const nameNote = requestedName ? '' : ' We gave it the unique name **' + result.boat.name + '**.';
        const balanceNote = action === 'buy' ? '\nRemaining wallet: ' + formatCurrency(result.balance) : '';
        return replyAfterDefer(interaction,
          '⚓ **' + (action === 'buy' ? 'Ship purchased!' : 'Ship granted!') + '**\n' +
          recipient.toString() + ' now owns ' + formatShip(result.boat) + costText + '.' + nameNote + balanceNote,
        );
      } catch (error) {
        if (error.message === 'Not enough berries for this purchase.') {
          return replyAfterDefer(interaction, 'You need ' + formatCurrency(price) + ' in your wallet to buy this ship.');
        }
        if (error.message.startsWith('That member already has a ship')) return replyAfterDefer(interaction, error.message);
        return replyAfterDefer(interaction, 'Could not save the fleet. Please check /boat fleet before retrying.');
      }
    }

    if (action !== 'rename' && action !== 'delete') {
      return replyAfterDefer(interaction, 'Choose a shipyard action.');
    }

    try {
      const boatId = interaction.options.getString('boat');
      const name = action === 'rename' ? String(interaction.options.getString('name') || '').trim().slice(0, 80) : null;
      if (action === 'rename' && !name) return replyAfterDefer(interaction, 'Enter the ship’s new name.');
      await updateBoats(client, guildId, interaction.user.id, boats => {
        const index = boats.findIndex(boat => String(boat.id) === boatId ||
          String(boat.name || '').toLowerCase() === String(boatId).toLowerCase());
        if (index < 0) throw new Error('That ship is not in your current fleet. Run /boat fleet and select it again.');
        if (action === 'rename') {
          if (boats.some((boat, i) => i !== index && String(boat.name || '').toLowerCase() === name.toLowerCase())) {
            throw new Error('You already have a ship with that name.');
          }
          boats[index].name = name;
        } else {
          boats.splice(index, 1);
        }
      });
      return replyAfterDefer(interaction, action === 'rename'
        ? '🚢 Renamed your ship to **' + name + '**.' : '🗑️ Removed that ship from your fleet.');
    } catch (error) {
      const message = error.message.startsWith('That ship is not') || error.message.startsWith('You already have')
        ? error.message : 'Could not update your fleet. Please check /boat fleet before retrying.';
      return replyAfterDefer(interaction, message);
    }
  },
};
