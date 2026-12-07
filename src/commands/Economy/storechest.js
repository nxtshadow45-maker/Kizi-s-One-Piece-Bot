import { ChannelType, SlashCommandBuilder } from 'discord.js';
import { getEconomyData, setEconomyData } from '../../utils/economy.js';
import { isForumPost } from '../../services/berryLootPosts.js';
import { addChestToInventory, findOwnedChest, getPlacedChests, ownedChestChoiceName, restorePlacedChest, savePlacedChests } from '../../services/playerChests.js';

export default {
  data: new SlashCommandBuilder()
    .setName('storechest')
    .setDescription('Pick up your own storage chest from a Forum post.')
    .addChannelOption(option => option.setName('location')
      .setDescription('Forum post currently holding your chest')
      .addChannelTypes(ChannelType.PublicThread)
      .setRequired(true))
    .addStringOption(option => option.setName('chest')
      .setDescription('Your chest placed in this Forum post')
      .setAutocomplete(true)
      .setRequired(true)),

  async autocomplete(interaction, client) {
    const location = interaction.options.getChannel('location');
    if (!location || !await isForumPost(location)) return interaction.respond([]);
    const placed = await getPlacedChests(client, interaction.guildId, location.id);
    const query = String(interaction.options.getFocused() || '').toLowerCase();
    return interaction.respond(placed
      .filter(chest => chest.ownerId === interaction.user.id && chest.name.toLowerCase().includes(query))
      .slice(0, 25)
      .map(chest => ({ name: ownedChestChoiceName({ ...chest, id: chest.chestId, status: 'placed', contents: [] }), value: chest.chestId })));
  },

  async execute(interaction, _config, client) {
    const location = interaction.options.getChannel('location');
    if (!location || location.guildId !== interaction.guildId || !await isForumPost(location)) {
      return interaction.reply({ content: 'Choose the Forum post containing your chest.', ephemeral: true });
    }

    await interaction.deferReply({ ephemeral: true });
    const placedBefore = await getPlacedChests(client, interaction.guildId, location.id);
    const record = placedBefore.find(chest =>
      chest.chestId === interaction.options.getString('chest')
      && chest.ownerId === interaction.user.id,
    );
    if (!record) return interaction.editReply({ content: 'That chest is not yours or is no longer placed in this post.' });

    const account = await getEconomyData(client, interaction.guildId, interaction.user.id);
    const originalAccount = structuredClone(account);
    const chest = findOwnedChest(account, record.chestId, interaction.user.id)
      || restorePlacedChest(account, record.chestData, interaction.user.id);
    if (!chest || chest.ownerId !== interaction.user.id || chest.status !== 'placed' || chest.locationId !== location.id) {
      return interaction.editReply({ content: 'Ownership could not be verified. The chest was left in place.' });
    }

    addChestToInventory(account, chest);
    const placedAfter = placedBefore.filter(entry => entry.chestId !== chest.id);
    if (!await setEconomyData(client, interaction.guildId, interaction.user.id, account)) {
      return interaction.editReply({ content: 'I could not save your chest pickup. It was left in the Forum post.' });
    }
    if (!await savePlacedChests(client, interaction.guildId, location.id, placedAfter)) {
      await setEconomyData(client, interaction.guildId, interaction.user.id, originalAccount);
      return interaction.editReply({ content: 'I could not update the Forum chest record. Your chest was left in place.' });
    }

    if (record.messageId) {
      const message = await location.messages.fetch(record.messageId).catch(() => null);
      if (message) {
        try {
          await message.delete();
        } catch {
          await setEconomyData(client, interaction.guildId, interaction.user.id, originalAccount);
          await savePlacedChests(client, interaction.guildId, location.id, placedBefore);
          return interaction.editReply({ content: 'I could not remove the chest marker from this post, so the chest pickup was canceled.' });
        }
      }
    }

    return interaction.editReply({
      content: 'Picked up **' + chest.name + '** and returned it to your inventory. You can place it again with /placechest.',
    });
  },
};
