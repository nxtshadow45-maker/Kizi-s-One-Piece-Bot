import { getEconomyData } from '../../utils/economy.js';
import { buildInventoryGui } from '../../services/inventoryGui.js';

export default {
  name: 'inventory_page',

  async execute(interaction, client, [viewerId, targetId, filter, pageValue]) {
    if (!viewerId || !targetId || interaction.user.id !== viewerId) {
      return interaction.reply({ content: 'This inventory menu belongs to another player.', ephemeral: true });
    }
    const page = Number(pageValue);
    if (!Number.isInteger(page) || page < 0) {
      return interaction.reply({ content: 'That inventory page is no longer available.', ephemeral: true });
    }
    const user = await client.users.fetch(targetId).catch(() => null);
    if (!user) return interaction.update({ content: 'That player is no longer available.', embeds: [], components: [] });
    const account = await getEconomyData(client, interaction.guildId, targetId);
    return interaction.update(buildInventoryGui({ user, account, viewerId, targetId, filter, page }));
  }
};
