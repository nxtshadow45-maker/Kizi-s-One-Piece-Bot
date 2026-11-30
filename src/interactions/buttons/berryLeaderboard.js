import { MessageFlags } from 'discord.js';
import { logger } from '../../utils/logger.js';
import {
  buildLeaderboardPayload,
  buildMyRankEmbed,
  collectBerryLeaderboard,
  loadLeaderboardSession,
  saveLeaderboardSession,
} from '../../services/berryLeaderboard.js';

const activeSessions = new Set();

export default {
  name: 'berrylb',

  async execute(interaction, client, args = []) {
    const [sessionId, action] = args;
    if (!sessionId || !action) {
      return interaction.reply({
        content: 'This leaderboard button is incomplete. Run /berry leaderboard again.',
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferUpdate();
    const session = await loadLeaderboardSession(client, sessionId);
    if (!session || session.guildId !== interaction.guildId) {
      return interaction.followUp({
        content: 'This leaderboard has expired. Run /berry leaderboard to open a fresh one.',
        flags: MessageFlags.Ephemeral,
      });
    }

    if (action === 'myrank') {
      return interaction.followUp({
        embeds: [buildMyRankEmbed(session, interaction.user)],
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
    }

    const lockKey = session.id;
    if (activeSessions.has(lockKey)) {
      return interaction.followUp({
        content: 'This leaderboard is updating. Please try again in a moment.',
        flags: MessageFlags.Ephemeral,
      });
    }
    activeSessions.add(lockKey);

    try {
      const pages = Math.max(1, Math.ceil(session.rows.length / 10));

      if (action === 'refresh') {
        const guild = interaction.guild || client.guilds.cache.get(session.guildId);
        if (!guild) {
          return interaction.followUp({
            content: 'I could not find this server to refresh its leaderboard.',
            flags: MessageFlags.Ephemeral,
          });
        }

        const snapshot = await collectBerryLeaderboard(client, guild);
        session.rows = snapshot.rows;
        session.refreshedAt = snapshot.refreshedAt;
        session.page = Math.min(session.page, Math.max(0, Math.ceil(session.rows.length / 10) - 1));
      } else if (action === 'first') {
        session.page = 0;
      } else if (action === 'previous') {
        session.page = Math.max(0, session.page - 1);
      } else if (action === 'next') {
        session.page = Math.min(pages - 1, session.page + 1);
      } else if (action === 'last') {
        session.page = pages - 1;
      } else {
        return interaction.followUp({
          content: 'That leaderboard action is not available.',
          flags: MessageFlags.Ephemeral,
        });
      }

      await saveLeaderboardSession(client, session);
      return interaction.editReply(buildLeaderboardPayload(session));
    } catch (error) {
      logger.error('Berry leaderboard button failed:', error);
      return interaction.followUp({
        content: action === 'refresh'
          ? 'I could not refresh the leaderboard. The last saved page is still available.'
          : 'I could not update the leaderboard. Please try again.',
        flags: MessageFlags.Ephemeral,
      }).catch(() => {});
    } finally {
      activeSessions.delete(lockKey);
    }
  },
};
