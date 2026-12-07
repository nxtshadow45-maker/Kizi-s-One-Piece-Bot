import { ChannelType, SlashCommandBuilder } from 'discord.js';
import openCaseCommand from './caseopen.js';

export default {
  ...openCaseCommand,
  data: new SlashCommandBuilder()
    .setName('caseopen')
    .setDescription('Open a case in a Forum post and claim an available deposit.')
    .addChannelOption(option => option.setName('post')
      .setDescription('Forum post whose public case you want to open')
      .addChannelTypes(ChannelType.PublicThread)
      .setRequired(false)),
};
