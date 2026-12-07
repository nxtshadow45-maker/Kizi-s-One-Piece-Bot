import { ChannelType, SlashCommandBuilder } from 'discord.js';
import { getEconomyData, getEconomyDataForAutocomplete, setEconomyData } from '../../utils/economy.js';
import { isForumPost } from '../../services/berryLootPosts.js';
import { addChestToInventory, ensureOwnedChests, findOwnedChest, getPlacedChests, ownedChestChoiceName, removeChestFromInventory, savePlacedChests } from '../../services/playerChests.js';

export default {
  data: new SlashCommandBuilder()
    .setName('placechest')
    .setDescription('Place one of your storage chests in a Forum or Forum post.')
    .addStringOption(option => option.setName('chest')
      .setDescription('Storage chest you own and carry')
      .setAutocomplete(true)
      .setRequired(true))
    .addChannelOption(option => option.setName('location')
      .setDescription('Forum to create a post in, or an existing Forum post')
      .addChannelTypes(ChannelType.GuildForum, ChannelType.PublicThread)
      .setRequired(true)),

  async autocomplete(interaction, client) {
    const account = await getEconomyDataForAutocomplete(client, interaction.guildId, interaction.user.id);
    const query = String(interaction.options.getFocused() || '').toLowerCase();
    return interaction.respond(ensureOwnedChests(account, interaction.user.id)
      .filter(chest => chest.status === 'inventory' && chest.name.toLowerCase().includes(query))
      .slice(0, 25)
      .map(chest => ({ name: ownedChestChoiceName(chest), value: chest.id })));
  },

  async execute(interaction, _config, client) {
    const location = interaction.options.getChannel('location');
    if (!location || location.guildId !== interaction.guildId
      || (location.type !== ChannelType.GuildForum && !await isForumPost(location))) {
      return interaction.reply({ content: 'Choose a Forum channel or a post inside a Forum.', ephemeral: true });
    }

    const account = await getEconomyData(client, interaction.guildId, interaction.user.id);
    const chest = findOwnedChest(account, interaction.options.getString('chest'), interaction.user.id);
    if (!chest || chest.ownerId !== interaction.user.id || chest.status !== 'inventory') {
      return interaction.reply({ content: 'Choose a storage chest you own that is in your inventory.', ephemeral: true });
    }

    await interaction.deferReply({ ephemeral: true });
    const originalAccount = structuredClone(account);
    let target = location;
    let createdPost = null;
    let postedMessage = null;
    try {
      if (location.type === ChannelType.GuildForum) {
        createdPost = await location.threads.create({
          name: ('Storage Chest — ' + chest.name).slice(0, 100),
          message: {
            content: '📦 **' + chest.name + '**\nOwned by <@' + interaction.user.id + '>. Stored items are private to the owner.\nUse /storechest here to pick it up.',
            allowedMentions: { users: [interaction.user.id], parse: [] },
          },
          reason: 'Owner placed a storage chest',
        });
        target = createdPost;
      } else {
        postedMessage = await target.send({
          content: '📦 **' + chest.name + '**\nOwned by <@' + interaction.user.id + '>. Stored items are private to the owner.\nUse /storechest here to pick it up.',
          allowedMentions: { users: [interaction.user.id], parse: [] },
        });
      }

      const existing = await getPlacedChests(client, interaction.guildId, target.id);
      const starter = createdPost && !createdPost.lastMessageId
        ? await createdPost.fetchStarterMessage().catch(() => null)
        : null;
      const record = {
        chestId: chest.id,
        chestData: { ...structuredClone(chest), status: 'placed', locationId: target.id },
        name: chest.name,
        ownerId: interaction.user.id,
        messageId: postedMessage?.id || createdPost?.lastMessageId || starter?.id || null,
        placedAt: Date.now(),
      };

      removeChestFromInventory(account, chest);
      chest.status = 'placed';
      chest.locationId = target.id;
      chest.messageId = record.messageId;
      if (!await setEconomyData(client, interaction.guildId, interaction.user.id, account)) {
        throw new Error('Could not save chest ownership.');
      }
      if (!await savePlacedChests(client, interaction.guildId, target.id, [...existing, record])) {
        await setEconomyData(client, interaction.guildId, interaction.user.id, originalAccount);
        throw new Error('Could not save the Forum chest record.');
      }

      return interaction.editReply({
        content: 'Placed **' + chest.name + '** in Forum post <#' + target.id + '>. Use /storechest there to retrieve it.',
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      if (postedMessage) await postedMessage.delete().catch(() => {});
      if (createdPost) await createdPost.delete('Storage chest placement failed').catch(() => {});
      await setEconomyData(client, interaction.guildId, interaction.user.id, originalAccount).catch(() => {});
      return interaction.editReply({ content: 'The chest could not be placed and saved. Check Forum permissions and try again.' });
    }
  },
};
