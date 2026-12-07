import { ChannelType, SlashCommandBuilder } from 'discord.js';
import { getEconomyData, setEconomyData } from '../../utils/economy.js';
import { isForumPost } from '../../services/berryLootPosts.js';
import { addChestToInventory, ensureOwnedChests, findOwnedChest, getPlacedChests, getPlacedChestsForAutocomplete, ownedChestChoiceName, restorePlacedChest, savePlacedChests } from '../../services/playerChests.js';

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

    const [placedResult, accountResult] = await Promise.allSettled([
      getPlacedChestsForAutocomplete(client, interaction.guildId, location.id),
      getEconomyDataForAutocomplete(client, interaction.guildId, interaction.user.id),
    ]);
    const placed = placedResult.status === 'fulfilled' ? placedResult.value : [];
    const account = accountResult.status === 'fulfilled' ? accountResult.value : null;
    const candidates = new Map();

    for (const record of placed) {
      if (record?.ownerId !== interaction.user.id || !record.chestId) continue;
      candidates.set(record.chestId, record);
    }

    if (account) {
      for (const chest of ensureOwnedChests(account, interaction.user.id)) {
        if (chest.ownerId !== interaction.user.id
          || chest.status !== 'placed'
          || chest.locationId !== location.id) continue;
        const existing = candidates.get(chest.id);
        candidates.set(chest.id, {
          ...existing,
          chestId: chest.id,
          chestData: chest,
          name: chest.name,
          ownerId: interaction.user.id,
          messageId: existing?.messageId || chest.messageId || null,
        });
      }
    }

    const query = String(interaction.options.getFocused() || '').toLowerCase();
    return interaction.respond([...candidates.values()]
      .filter(chest => String(chest.name || chest.chestData?.name || '').toLowerCase().includes(query))
      .slice(0, 25)
      .map(chest => {
        const data = chest.chestData || {};
        const id = chest.chestId || data.id;
        return {
          name: ownedChestChoiceName({
            ...data,
            id,
            name: chest.name || data.name,
            status: 'placed',
            contents: data.contents || [],
          }),
          value: id,
        };
      }));
  },

  async execute(interaction, _config, client) {
    const location = interaction.options.getChannel('location');
    if (!location || location.guildId !== interaction.guildId || !await isForumPost(location)) {
      return interaction.reply({ content: 'Choose the Forum post containing your chest.', ephemeral: true });
    }

    await interaction.deferReply({ ephemeral: true });
    const placedBefore = await getPlacedChests(client, interaction.guildId, location.id);
    const account = await getEconomyData(client, interaction.guildId, interaction.user.id);
    const originalAccount = structuredClone(account);
    const selectedChestId = interaction.options.getString('chest');
    const accountChest = ensureOwnedChests(account, interaction.user.id).find(chest =>
      chest.id === selectedChestId
      && chest.ownerId === interaction.user.id
      && chest.status === 'placed'
      && chest.locationId === location.id,
    );
    const record = placedBefore.find(chest =>
      chest.chestId === selectedChestId
      && chest.ownerId === interaction.user.id,
    ) || (accountChest ? {
      chestId: accountChest.id,
      chestData: accountChest,
      name: accountChest.name,
      ownerId: interaction.user.id,
      messageId: accountChest.messageId || null,
    } : null);
    if (!record) return interaction.editReply({ content: 'That chest is not yours or is no longer placed in this post.' });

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
