import { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder } from 'discord.js';
import fetch from 'node-fetch';
import dotenv from 'dotenv';

dotenv.config();

const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const commands = [
  new SlashCommandBuilder()
    .setName('generatekey')
    .setDescription('Generate your unique non-transferable API Key for 25 RDT Points')
];

const token = (process.env.DISCORD_BOT_TOKEN || '').trim();
const rest = new REST({ version: '10' }).setToken(token);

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

    const accountAgeMs = Date.now() - interaction.user.createdTimestamp;
    const ninetyDaysMs = 90 * 24 * 60 * 60 * 1000;

    if (accountAgeMs < ninetyDaysMs) {
      return interaction.editReply({
        content: '❌ **Access Denied:** Your Discord account must be at least 3 months (90 days) old to generate an API Key.'
      });
    }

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
          content: `🔑 **Your Unique API Key:** \`${data.apiKey}\`\n🎁 **Bonus:** +25 RDT Points\n\n⚠️ **WARNING:** Please, do not share this key. It is only a one-time key and cannot be generated again.`
        });
      } else {
        await interaction.editReply({
          content: `❌ ${data.error || 'Server error occurred while generating key.'}`
        });
      }
    } catch (err) {
      console.error('[BOT] Connection Error:', err);
      await interaction.editReply({
        content: '❌ Error connecting to the website server. Please ensure server.js is active.'
      });
    }
  }
});

if (!token) {
  console.error('[BOT] ERROR: DISCORD_BOT_TOKEN environment variable is missing!');
} else {
  client.login(token).catch(err => {
    console.error('[BOT] Failed to log in to Discord:', err.message);
  });
}
