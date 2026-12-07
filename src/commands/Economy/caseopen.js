import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  escapeMarkdown,
} from 'discord.js';
import { getItemCase, listAvailableCaseDeposits, claimCaseDeposit } from '../../services/caseDrops.js';
import { isForumPost } from '../../services/berryLootPosts.js';
import { logger } from '../../utils/logger.js';
import { InteractionHelper } from '../../utils/interactionHelper.js';

const PAGE_SIZE = 25;
const SESSION_LENGTH_MS = 15 * 60 * 1000;

function buildCasePanel(caseRecord, page = 0, selectedDepositId = null, notice = '') {
  const available = listAvailableCaseDeposits(caseRecord);
  const pageCount = Math.max(1, Math.ceil(available.length / PAGE_SIZE));
  const safePage = Math.max(0, Math.min(pageCount - 1, page));
  const pageItems = available.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);
  const lines = pageItems.map(deposit =>
    '• **' + escapeMarkdown(deposit.itemName || 'Unknown item') + '** × ' + deposit.remainingQuantity +
    ' — deposited by ' + escapeMarkdown(deposit.depositorName || 'Unknown member'),
  );
  const selected = available.find(deposit => deposit.id === selectedDepositId);
  const description = [
    notice,
    '**Available contents**',
    lines.length ? lines.join('\n') : 'This case is empty. New items can still be deposited here.',
    selected ? '\nSelected: **' + escapeMarkdown(selected.itemName) + '** × ' + selected.remainingQuantity + '.' : '',
    pageCount > 1 ? '\nPage ' + (safePage + 1) + ' of ' + pageCount + '.' : '',
  ].filter(Boolean).join('\n').slice(0, 4000);

  const embed = new EmbedBuilder()
    .setColor(0x1abc9c)
    .setTitle('📦 Item Case')
    .setDescription(description)
    .setFooter({ text: 'Each deposit is tracked separately. Claiming transfers the full selected stack.' });

  const components = [];
  if (pageItems.length) {
    const menu = new StringSelectMenuBuilder()
      .setCustomId('caseopen_select')
      .setPlaceholder('Select a case item')
      .setMinValues(1)
      .setMaxValues(1)
      .addOptions(pageItems.map(deposit => ({
        label: (deposit.itemName + ' × ' + deposit.remainingQuantity).slice(0, 100),
        description: ('Deposited by ' + (deposit.depositorName || 'Unknown member')).slice(0, 100),
        value: deposit.id,
        default: deposit.id === selectedDepositId,
      })));
    components.push(new ActionRowBuilder().addComponents(menu));
  }

  const claim = new ButtonBuilder()
    .setCustomId('caseopen_claim')
    .setLabel('Claim selected')
    .setStyle(ButtonStyle.Success)
    .setDisabled(!selected);
  const refresh = new ButtonBuilder()
    .setCustomId('caseopen_refresh')
    .setLabel('Refresh')
    .setStyle(ButtonStyle.Secondary);
  const close = new ButtonBuilder()
    .setCustomId('caseopen_close')
    .setLabel('Close')
    .setStyle(ButtonStyle.Secondary);
  components.push(new ActionRowBuilder().addComponents(claim, refresh, close));

  if (pageCount > 1) {
    const previous = new ButtonBuilder()
      .setCustomId('caseopen_previous')
      .setLabel('Previous')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(safePage === 0);
    const next = new ButtonBuilder()
      .setCustomId('caseopen_next')
      .setLabel('Next')
      .setStyle(ButtonStyle.Secondary)
      .setDisabled(safePage >= pageCount - 1);
    components.push(new ActionRowBuilder().addComponents(previous, next));
  }

  return { embeds: [embed], components, page: safePage };
}

export default {
  data: new SlashCommandBuilder()
    .setName('opencase')
    .setDescription('Open a case in a Forum post and claim an available deposit.')
    .addChannelOption(option => option.setName('post')
      .setDescription('Forum post whose public case you want to open')
      .addChannelTypes(ChannelType.PublicThread)
      .setRequired(false)),

  async execute(interaction, _config, client) {
    if (!interaction.deferred && !await InteractionHelper.safeDefer(interaction, { flags: MessageFlags.Ephemeral })) return;
    const post = interaction.options.getChannel('post') || interaction.channel;
    if (!await isForumPost(post)) {
      return interaction.editReply({
        content: '❌ **Choose a Forum post**\nSelect a Forum post with the `post` option, or run `/opencase` from inside that post.',
        flags: MessageFlags.Ephemeral,
      });
    }

    let caseRecord;
    try {
      caseRecord = await getItemCase(client, interaction.guildId, post.parentId, post.id);
    } catch (error) {
      logger.error('Could not read Forum item case:', { guildId: interaction.guildId, threadId: post.id, error });
      return interaction.editReply({ content: 'The case could not be loaded right now. Please try again shortly.' });
    }

    if (!caseRecord) {
      return interaction.editReply({
        content: '❌ **No Case Found**\nThere is no item case in <#' + post.id + '> yet. Ask an Admin to add one with `/kizicase`.',
      });
    }

    let page = 0;
    let selectedDepositId = null;
    let notice = '';
    let panel = buildCasePanel(caseRecord, page, selectedDepositId, notice);
    await interaction.editReply({ embeds: panel.embeds, components: panel.components });

    const message = await interaction.fetchReply();
    const collector = message.createMessageComponentCollector({
      time: SESSION_LENGTH_MS,
      filter: component => component.user.id === interaction.user.id,
    });

    collector.on('collect', async component => {
      try {
        if (component.isStringSelectMenu() && component.customId === 'caseopen_select') {
          selectedDepositId = component.values[0] || null;
          panel = buildCasePanel(caseRecord, page, selectedDepositId, notice);
          await component.update({ embeds: panel.embeds, components: panel.components });
          return;
        }

        if (component.customId === 'caseopen_close') {
          await component.update({ content: 'Case closed.', embeds: [], components: [] });
          collector.stop('closed');
          return;
        }

        await component.deferUpdate();
        if (component.customId === 'caseopen_previous') {
          page = Math.max(0, page - 1);
          selectedDepositId = null;
          notice = '';
        } else if (component.customId === 'caseopen_next') {
          page += 1;
          selectedDepositId = null;
          notice = '';
        } else if (component.customId === 'caseopen_refresh') {
          caseRecord = await getItemCase(client, interaction.guildId, post.parentId, post.id);
          notice = caseRecord ? 'Case contents refreshed.' : 'This Forum post no longer has a saved case.';
        } else if (component.customId === 'caseopen_claim') {
          if (!selectedDepositId) {
            notice = 'Select an available deposit first.';
          } else {
            const result = await claimCaseDeposit(client, {
              guildId: interaction.guildId,
              parentForumId: post.parentId,
              threadId: post.id,
              depositId: selectedDepositId,
              userId: interaction.user.id,
              username: interaction.user.username,
            });
            if (result.status === 'claimed') {
              notice = '✅ You claimed **' + escapeMarkdown(result.deposit.itemName) + '** × ' + result.quantity + '.';
            } else if (result.status === 'unavailable') {
              notice = 'That deposit was already claimed or is no longer available. The case has been refreshed.';
            } else {
              notice = 'This Forum post no longer has a saved case.';
            }
            caseRecord = result.caseRecord || await getItemCase(client, interaction.guildId, post.parentId, post.id);
            selectedDepositId = null;
          }
        }

        if (!caseRecord) {
          await interaction.editReply({ content: 'This Forum post no longer has a saved case.', embeds: [], components: [] });
          collector.stop('missing');
          return;
        }

        panel = buildCasePanel(caseRecord, page, selectedDepositId, notice);
        page = panel.page;
        await interaction.editReply({ embeds: panel.embeds, components: panel.components });
      } catch (error) {
        logger.error('Forum case interaction failed:', { guildId: interaction.guildId, threadId: post.id, error });
        try {
          caseRecord = await getItemCase(client, interaction.guildId, post.parentId, post.id);
          notice = 'This action could not be completed. The case contents have been refreshed.';
          if (caseRecord) {
            panel = buildCasePanel(caseRecord, page, null, notice);
            await interaction.editReply({ embeds: panel.embeds, components: panel.components });
          } else {
            await interaction.editReply({ content: 'The case could not be loaded. Please try again later.', embeds: [], components: [] });
            collector.stop('read-error');
          }
        } catch {
          await interaction.editReply({ content: 'The case could not be loaded. Please try again later.', embeds: [], components: [] }).catch(() => {});
          collector.stop('read-error');
        }
      }
    });

    collector.on('end', (_collected, reason) => {
      if (reason === 'time') {
        interaction.editReply({ content: 'This case session expired.', embeds: [], components: [] }).catch(() => {});
      }
    });
  },
};
