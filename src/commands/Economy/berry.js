import { SlashCommandBuilder } from 'discord.js';
import { formatCurrency, getEconomyData } from '../../utils/economy.js';
import { adjustBerries, isConfiguredOwner, isStaff } from '../../services/berryRpg.js';
import {
  buildLeaderboardPayload,
  collectBerryLeaderboard,
  createLeaderboardSession,
  deleteLeaderboardSession,
  saveLeaderboardSession,
} from '../../services/berryLeaderboard.js';

export default {
  data: new SlashCommandBuilder()
    .setName('berry')
    .setDescription('Check or manage your Berry balance.')
    .addSubcommand(sub => sub.setName('balance').setDescription('Check your or another member’s Berries.')
      .addUserOption(option => option.setName('user').setDescription('Member to check')))
    .addSubcommand(sub => sub.setName('leaderboard').setDescription('Show the richest characters in this server.'))
    .addSubcommand(sub => sub.setName('give').setDescription('Give a member Berries (owner only).')
      .addUserOption(option => option.setName('user').setDescription('Member receiving Berries').setRequired(true))
      .addIntegerOption(option => option.setName('amount').setDescription('Whole number of Berries').setMinValue(1).setRequired(true))),

  async execute(interaction, config, client) {
    const action = interaction.options.getSubcommand();
    if (action === 'leaderboard') {
      if (!interaction.inGuild()) {
        return interaction.reply({ content: 'Use the Berry leaderboard in a server.', ephemeral: true });
      }

      await interaction.deferReply();
      let session = null;
      try {
        const snapshot = await collectBerryLeaderboard(client, interaction.guild);
        session = createLeaderboardSession(snapshot, interaction.guildId);
        await saveLeaderboardSession(client, session);
        return await interaction.editReply(buildLeaderboardPayload(session));
      } catch (error) {
        if (session) await deleteLeaderboardSession(client, session.id);
        return interaction.editReply({
          content: 'I could not load the Berry leaderboard right now. Please try again in a moment.',
          embeds: [],
          components: [],
          allowedMentions: { parse: [] },
        });
      }
    }

    if (action === 'balance') {
      const user = interaction.options.getUser('user') || interaction.user;
      const account = await getEconomyData(client, interaction.guildId, user.id);
      return interaction.reply({ content: '<:Berry:1573798988988031087> **' + user.username + '** has **' + formatCurrency(account.wallet) + '**.', ephemeral: true });
    }

    if (!isConfiguredOwner(interaction)) {
      return interaction.reply({ content: 'Only the configured bot owner can use /berry give.', ephemeral: true });
    }

    const user = interaction.options.getUser('user');
    const amount = interaction.options.getInteger('amount');
    if (user.bot) return interaction.reply({ content: 'Berries can only be given to people.', ephemeral: true });
    const balance = await adjustBerries(client, interaction.guildId, user.id, amount);
    return interaction.reply({ content: '<:Berry:1573798988988031087> Gave **' + formatCurrency(amount) + '** to ' + user.toString() + '. Their new balance is **' + formatCurrency(balance) + '**.', ephemeral: true });
  }
};

