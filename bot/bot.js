import { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder } from 'discord.js';
import fetch from 'node-fetch';
import dotenv from 'dotenv';

dotenv.config();

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const commands = [
  new SlashCommandBuilder()
    .setName('generatekey')
    .setDescription('Generate an API Key for 25 RDT Points on the website')
];

const rest = new REST({ version: '10' }).setToken(process.env.DISCORD_BOT_TOKEN);

async function registerCommands() {
  try {
    console.log('[BOT] Registering slash commands...');
    await rest.put(
      Routes.applicationCommands(process.env.CLIENT_ID),
      { body: commands }
    );
    console.log('[BOT] Slash commands registered successfully!');
  } catch (error) {
    console.error('[BOT] Error registering slash commands:', error);
  }
}

client.on('ready', () => {
  console.log(`[BOT] Logged in successfully as ${client.user.tag}!`);
  registerCommands();
});

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  if (interaction.commandName === 'generatekey') {
    await interaction.deferReply({ ephemeral: true });

    try {
      const serverUrl = process.env.SERVER_URL || 'http://localhost:3000';
      const cleanServerUrl = serverUrl.replace(/\/+$/, '');

      const response = await fetch(`${cleanServerUrl}/api/bot/create-key`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-bot-secret': process.env.BOT_SECRET_KEY
        },
        body: JSON.stringify({
          discordId: interaction.user.id,
          points: 25
        })
      });

      const data = await response.json();

      if (response.ok) {
        await interaction.editReply({
          content: `Your API Key generated successfully!\n\n**Key:** \`${data.apiKey}\`\n**Points:** 25 RDT Points\n\nPaste this key into the website overlay to gain access!`
        });
      } else {
        await interaction.editReply({
          content: `Failed to generate key: ${data.error || 'Server error.'}`
        });
      }
    } catch (err) {
      console.error('[BOT] Connection Error:', err);
      await interaction.editReply({
        content: 'Error connecting to the website server. Ensure server.js is running.'
      });
    }
  }
});

if (!process.env.DISCORD_BOT_TOKEN) {
  console.error('[BOT] ERROR: DISCORD_BOT_TOKEN environment variable is missing!');
} else {
  client.login(process.env.DISCORD_BOT_TOKEN).catch(err => {
    console.error('[BOT] Failed to log in to Discord:', err.message);
  });
}
