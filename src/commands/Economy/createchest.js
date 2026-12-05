import { SlashCommandBuilder } from 'discord.js';
import { getEconomyData, setEconomyData } from '../../utils/economy.js';
import { createOwnedChest, ensureOwnedChests } from '../../services/playerChests.js';

const MAX_OWNED_CHESTS = 10;

export default {
  data: new SlashCommandBuilder()
    .setName('createchest')
    .setDescription('Create a personal storage chest with five item spaces.')
    .addStringOption(option => option.setName('name')
      .setDescription('Name for your storage chest')
      .setMinLength(1)
      .setMaxLength(80)
      .setRequired(true)),

  async execute(interaction, _config, client) {
    const account = await getEconomyData(client, interaction.guildId, interaction.user.id);
    if (ensureOwnedChests(account).length >= MAX_OWNED_CHESTS) {
      return interaction.reply({ content: 'You can own up to ' + MAX_OWNED_CHESTS + ' storage chests.', ephemeral: true });
    }

    const chest = createOwnedChest(account, interaction.options.getString('name'), interaction.user.id);
    if (!await setEconomyData(client, interaction.guildId, interaction.user.id, account)) {
      return interaction.reply({ content: 'I could not save your storage chest. Please try again.', ephemeral: true });
    }
    return interaction.reply({
      content: '📦 Created **' + chest.name + '**. It is now in your inventory and can hold up to 5 items. Use /store to manage it.',
      ephemeral: true,
    });
  },
};
