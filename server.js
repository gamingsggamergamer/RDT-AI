import express from 'express';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const app = express();
app.use(express.json({ limit: '100mb' }));
app.use(express.static('public'));

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const DB_FILE = path.resolve('users_db.json');
const KEYS_FILE = path.resolve('valid_keys.json');

function loadJSON(filePath, fallback = {}) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    }
  } catch (err) {
    console.error(`Error reading ${filePath}:`, err);
  }
  return fallback;
}

function saveJSON(filePath, data) {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
  } catch (err) {
    console.error(`Error saving ${filePath}:`, err);
  }
}

let usersDB = loadJSON(DB_FILE, {});
let validApiKeys = loadJSON(KEYS_FILE, {});

function loadAssets() {
  try {
    const filePath = path.resolve('assets.json');
    if (!fs.existsSync(filePath)) return 'No assets.json file found.';
    const data = fs.readFileSync(filePath, 'utf8');
    const parsedAssets = JSON.parse(data);
    let assetString = 'APPROVED ROBLOX IMAGE IDS:\n';
    for (const [key, value] of Object.entries(parsedAssets)) {
      assetString += `- ${key}: rbxassetid://${value}\n`;
    }
    return assetString;
  } catch (error) {
    return 'Failed to load assets.json.';
  }
}

const ASSET_IDS = loadAssets();

const SYSTEM_INSTRUCTION = `
You are RDT-AI, an expert Roblox Luau Developer Tool.

CRITICAL INSTRUCTIONS & RULES:
1. STRICT IMAGE ID USAGE:
   - When generating UI scripts with ImageLabels or ImageButtons, ONLY use the approved Image IDs provided below:
   ${ASSET_IDS}

2. SCRIPTING & UI STANDARDS:
   - Always output clean, polished Luau Roblox scripts.
   - Name scripts and UI objects like a professional coder (e.g., "ShopUI", "UpgradeUI").
   - DO NOT write any comment lines inside any script.
   - Explain where to place each script in the Explorer hierarchy using clean text.
   - UI Rules: Square buttons, Left Center, sharp edges, UIStroke Black Thick 2, white text with TextStroke Black 2 Thick, UIGradient shadow. Always ensure PC & Mobile compatibility.

3. DYNAMIC FEATURE RECOMMENDATIONS:
   - At the very end of EVERY code response, recommend EXACTLY 5 new features:
     
     You should add next: Your features.
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Feature recommendation 1]
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Feature recommendation 2]
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Feature recommendation 3]
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Feature recommendation 4]
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Feature recommendation 5]
`;

app.post('/api/bot/create-key', (req, res) => {
  const secret = req.headers['x-bot-secret'];
  if (secret !== process.env.BOT_SECRET_KEY) {
    return res.status(403).json({ error: 'Unauthorized bot access.' });
  }

  const { discordId, points } = req.body;
  if (!discordId) return res.status(400).json({ error: 'Missing discordId' });

  validApiKeys = loadJSON(KEYS_FILE, validApiKeys);

  const existingKey = Object.values(validApiKeys).find(k => k.discordId === discordId);
  if (existingKey) {
    return res.status(400).json({ error: 'You have already generated an API Key! Keys are strictly limited to one per user.' });
  }

  const generatedKey = 'RDT-' + crypto.randomBytes(8).toString('hex').toUpperCase();

  validApiKeys[generatedKey] = {
    points: points || 25,
    status: 'unused',
    discordId: discordId,
    createdAt: new Date().toISOString()
  };

  saveJSON(KEYS_FILE, validApiKeys);

  res.json({ success: true, apiKey: generatedKey });
});

app.post('/api/user/init', (req, res) => {
  const { userId } = req.body;
  if (!userId) return res.status(400).json({ error: 'Missing userId' });

  usersDB = loadJSON(DB_FILE, usersDB);

  if (!usersDB[userId]) {
    usersDB[userId] = {
      rdtpoints: 50,
      totalUsage: 0,
      authenticated: false,
      lastKeyUsed: null,
      chats: []
    };
    saveJSON(DB_FILE, usersDB);
  }

  res.json({
    rdtpoints: usersDB[userId].rdtpoints,
    totalUsage: usersDB[userId].totalUsage || 0,
    authenticated: usersDB[userId].authenticated,
    chats: usersDB[userId].chats || []
  });
});

app.post('/api/user/verify-key', (req, res) => {
  const { userId, apiKey } = req.body;
  if (!userId || !apiKey) return res.status(400).json({ error: 'Missing userId or apiKey' });

  validApiKeys = loadJSON(KEYS_FILE, validApiKeys);
  usersDB = loadJSON(DB_FILE, usersDB);

  const keyData = validApiKeys[apiKey];

  if (!keyData) {
    return res.status(400).json({ error: 'Invalid API Key. Generate one from our Discord server.' });
  }

  if (keyData.status === 'used' && keyData.usedBy !== userId) {
    return res.status(400).json({ error: 'This API Key has already been redeemed by another account.' });
  }

  if (!usersDB[userId]) {
    usersDB[userId] = { rdtpoints: 50, totalUsage: 0, authenticated: false, chats: [] };
  }

  if (keyData.status === 'unused') {
    const bonusPoints = keyData.points || 25;
    usersDB[userId].rdtpoints += bonusPoints;
    keyData.status = 'used';
    keyData.usedBy = userId;
  }

  usersDB[userId].authenticated = true;
  usersDB[userId].lastKeyUsed = apiKey;

  saveJSON(DB_FILE, usersDB);
  saveJSON(KEYS_FILE, validApiKeys);

  res.json({
    success: true,
    rdtpoints: usersDB[userId].rdtpoints,
    totalUsage: usersDB[userId].totalUsage || 0,
    authenticated: true
  });
});

app.post('/api/user/save-chats', (req, res) => {
  const { userId, chats } = req.body;
  if (!userId) return res.status(400).json({ error: 'Missing userId' });

  usersDB = loadJSON(DB_FILE, usersDB);
  if (usersDB[userId]) {
    usersDB[userId].chats = chats || [];
    saveJSON(DB_FILE, usersDB);
  }
  res.json({ success: true });
});

app.post('/api/chat', async (req, res) => {
  try {
    const { history, message, files, userId, model } = req.body;

    usersDB = loadJSON(DB_FILE, usersDB);

    if (!userId || !usersDB[userId] || !usersDB[userId].authenticated) {
      return res.status(403).json({ error: 'Access denied. Authenticate with an API Key first.' });
    }

    if (usersDB[userId].rdtpoints < 1) {
      return res.status(400).json({ error: 'Insufficient RDT Points. Generate bonus keys in Discord!' });
    }

    const formattedContents = [];

    if (history && Array.isArray(history)) {
      history.forEach(msg => {
        const role = msg.role === 'user' ? 'user' : 'model';
        const parts = [];
        if (msg.text) parts.push({ text: msg.text });
        if (msg.files && Array.isArray(msg.files)) {
          msg.files.forEach(f => {
            const base64Data = f.data.split(',')[1] || f.data;
            parts.push({ inlineData: { mimeType: f.type || 'image/png', data: base64Data } });
          });
        }
        if (parts.length > 0) formattedContents.push({ role, parts });
      });
    }

    const currentParts = [];
    if (message) currentParts.push({ text: message });
    if (files && Array.isArray(files)) {
      files.forEach(f => {
        const base64Data = f.data.split(',')[1] || f.data;
        currentParts.push({ inlineData: { mimeType: f.type || 'image/png', data: base64Data } });
      });
    }

    if (currentParts.length > 0) {
      formattedContents.push({ role: 'user', parts: currentParts });
    }

    if (formattedContents.length > 0 && formattedContents[formattedContents.length - 1].role === 'model') {
      formattedContents.pop();
    }

    const targetModel = model || 'gemini-3.6-flash';

    const response = await ai.models.generateContent({
      model: targetModel,
      contents: formattedContents,
      config: { systemInstruction: SYSTEM_INSTRUCTION }
    });

    let replyText = response.text || response.candidates?.[0]?.content?.parts?.map(p => p.text).join('') || '';

    usersDB[userId].rdtpoints -= 1;
    usersDB[userId].totalUsage = (usersDB[userId].totalUsage || 0) + 1;
    saveJSON(DB_FILE, usersDB);

    res.json({
      reply: replyText,
      remainingPoints: usersDB[userId].rdtpoints,
      totalUsage: usersDB[userId].totalUsage
    });

  } catch (error) {
    console.error('API Error:', error);
    res.status(500).json({ error: error.message || 'Failed to generate response.' });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server active on port ${PORT}`));
