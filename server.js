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

const PORT = process.env.PORT || 3000;

const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.resolve('.');

if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_FILE = path.join(DATA_DIR, 'users_db.json');
const KEYS_FILE = path.join(DATA_DIR, 'valid_keys.json');

const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY || '';
const SESSION_SECRET =
  process.env.SESSION_SECRET ||
  process.env.BOT_SECRET_KEY ||
  'CHANGE_THIS_SESSION_SECRET';

const ai = GEMINI_API_KEY
  ? new GoogleGenAI({ apiKey: GEMINI_API_KEY })
  : null;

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

    if (!fs.existsSync(filePath)) {
      return 'No assets.json file found.';
    }

    const data = fs.readFileSync(filePath, 'utf8');
    const parsedAssets = JSON.parse(data);

    let assetString = 'APPROVED ROBLOX IMAGE IDS:\n';

    for (const [key, value] of Object.entries(parsedAssets)) {
      const id = String(value).replace('rbxassetid://', '');
      assetString += `- ${key}: rbxassetid://${id}\n`;
    }

    return assetString;
  } catch (error) {
    console.error('Asset loading error:', error);
    return 'Failed to load assets.json.';
  }
}

const ASSET_IDS = loadAssets();

const SYSTEM_INSTRUCTION = `
You are RDT-AI, an expert Roblox Luau Developer Tool.

CRITICAL INSTRUCTIONS & RULES:

1. STRICT IMAGE ID USAGE:
   - When generating UI scripts with ImageLabels or ImageButtons, ONLY use the approved Image IDs provided below.

${ASSET_IDS}

2. SCRIPTING & UI STANDARDS:
   - Always output clean, polished Luau Roblox scripts.
   - Name scripts and UI objects like a professional coder.
   - DO NOT write any comment lines inside any script.
   - Explain where to place each script in the Explorer hierarchy using clean text.
   - UI Rules: Square buttons, Left Center, sharp edges, UIStroke Black Thick 2, white text with TextStroke Black 2 Thick, UIGradient shadow.
   - Always ensure PC & Mobile compatibility.

3. DYNAMIC FEATURE RECOMMENDATIONS:
   - At the very end of EVERY code response, recommend EXACTLY 5 new features:

     You should add next: Your features.
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Feature recommendation 1]
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Feature recommendation 2]
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Feature recommendation 3]
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Feature recommendation 4]
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Feature recommendation 5]
`;

function getCookie(req, name) {
  const header = req.headers.cookie || '';

  const parts = header.split(';');

  for (const part of parts) {
    const trimmed = part.trim();

    if (!trimmed.startsWith(`${name}=`)) {
      continue;
    }

    return decodeURIComponent(trimmed.substring(name.length + 1));
  }

  return null;
}

function createSessionToken(userId) {
  const payload = Buffer.from(
    JSON.stringify({
      userId,
      createdAt: Date.now()
    })
  ).toString('base64url');

  const signature = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payload)
    .digest('base64url');

  return `${payload}.${signature}`;
}

function verifySessionToken(token) {
  try {
    if (!token || !token.includes('.')) {
      return null;
    }

    const [payload, signature] = token.split('.');

    const expectedSignature = crypto
      .createHmac('sha256', SESSION_SECRET)
      .update(payload)
      .digest('base64url');

    const a = Buffer.from(signature);
    const b = Buffer.from(expectedSignature);

    if (
      a.length !== b.length ||
      !crypto.timingSafeEqual(a, b)
    ) {
      return null;
    }

    const decoded = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8')
    );

    if (!decoded.userId) {
      return null;
    }

    return decoded.userId;
  } catch {
    return null;
  }
}

function setSessionCookie(res, userId) {
  const token = createSessionToken(userId);

  res.setHeader(
    'Set-Cookie',
    `rdt_session=${encodeURIComponent(token)}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`
  );
}

function clearSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    'rdt_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax'
  );
}

function getAuthenticatedUser(req) {
  const token = getCookie(req, 'rdt_session');
  const userId = verifySessionToken(token);

  if (!userId) {
    return null;
  }

  usersDB = loadJSON(DB_FILE, usersDB);

  const user = usersDB[userId];

  if (!user || !user.authenticated) {
    return null;
  }

  return {
    userId,
    user
  };
}

function ensureUser(userId) {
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

  return usersDB[userId];
}

function normalizeEffort(value) {
  const effort = String(value || 'medium').toLowerCase();

  if (effort === 'low') return 'low';
  if (effort === 'high') return 'high';

  return 'medium';
}

function calculateUsageCost(durationMs) {
  const seconds = Math.max(0, durationMs) / 1000;

  const cost = seconds / 6;

  return Math.max(0.01, Number(cost.toFixed(2)));
}

function getModelProvider(model) {
  if (model === 'stealth/space-bunny-alpha') {
    return 'openrouter';
  }

  return 'gemini';
}

async function generateWithGemini({
  model,
  contents,
  effort
}) {
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }

  const response = await ai.models.generateContent({
    model,
    contents,
    config: {
      systemInstruction: SYSTEM_INSTRUCTION,
      thinkingConfig: {
        thinkingLevel: effort
      }
    }
  });

  return (
    response.text ||
    response.candidates?.[0]?.content?.parts
      ?.map(part => part.text || '')
      .join('') ||
    ''
  );
}

function convertHistoryForOpenRouter(history) {
  const messages = [];

  messages.push({
    role: 'system',
    content: SYSTEM_INSTRUCTION
  });

  if (!Array.isArray(history)) {
    return messages;
  }

  for (const msg of history) {
    if (!msg || !msg.role) {
      continue;
    }

    const role =
      msg.role === 'model'
        ? 'assistant'
        : 'user';

    const content = [];

    if (msg.text) {
      content.push({
        type: 'text',
        text: String(msg.text)
      });
    }

    if (Array.isArray(msg.files)) {
      for (const file of msg.files) {
        if (!file?.data) {
          continue;
        }

        if (String(file.type || '').startsWith('image/')) {
          content.push({
            type: 'image_url',
            image_url: {
              url: file.data
            }
          });
        } else if (String(file.type || '').startsWith('video/')) {
          content.push({
            type: 'video_url',
            video_url: {
              url: file.data
            }
          });
        }
      }
    }

    if (content.length === 0) {
      continue;
    }

    messages.push({
      role,
      content:
        content.length === 1 && content[0].type === 'text'
          ? content[0].text
          : content
    });
  }

  return messages;
}

async function generateWithOpenRouter({
  model,
  history,
  message,
  files,
  effort
}) {
  if (!OPENROUTER_API_KEY) {
    throw new Error(
      'OPENROUTER_API_KEY is not configured on the server.'
    );
  }

  const messages = convertHistoryForOpenRouter(history);

  const currentContent = [];

  if (message) {
    currentContent.push({
      type: 'text',
      text: message
    });
  }

  if (Array.isArray(files)) {
    for (const file of files) {
      if (!file?.data) {
        continue;
      }

      const mimeType = String(file.type || '');

      if (mimeType.startsWith('image/')) {
        currentContent.push({
          type: 'image_url',
          image_url: {
            url: file.data
          }
        });
      } else if (mimeType.startsWith('video/')) {
        currentContent.push({
          type: 'video_url',
          video_url: {
            url: file.data
          }
        });
      }
    }
  }

  if (currentContent.length > 0) {
    messages.push({
      role: 'user',
      content:
        currentContent.length === 1 &&
        currentContent[0].type === 'text'
          ? currentContent[0].text
          : currentContent
    });
  }

  const body = {
    model,
    messages,
    stream: false,
    reasoning: {
      effort,
      exclude: true
    }
  };

  const response = await fetch(
    'https://openrouter.ai/api/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${OPENROUTER_API_KEY}`,
        'Content-Type': 'application/json',
        'HTTP-Referer':
          process.env.SITE_URL || '',
        'X-Title': 'RDT-AI Studio'
      },
      body: JSON.stringify(body)
    }
  );

  const rawText = await response.text();

  let data;

  try {
    data = JSON.parse(rawText);
  } catch {
    throw new Error(
      `OpenRouter returned invalid JSON: ${rawText.substring(0, 500)}`
    );
  }

  if (!response.ok) {
    throw new Error(
      data?.error?.message ||
      data?.error ||
      `OpenRouter request failed with HTTP ${response.status}.`
    );
  }

  return (
    data?.choices?.[0]?.message?.content ||
    ''
  );
}

app.get('/api/auth/session', (req, res) => {
  const authenticatedUser = getAuthenticatedUser(req);

  if (!authenticatedUser) {
    return res.json({
      authenticated: false
    });
  }

  const { userId, user } = authenticatedUser;

  res.json({
    authenticated: true,
    userId,
    rdtpoints: Number(user.rdtpoints || 0),
    totalUsage: Number(user.totalUsage || 0),
    chats: user.chats || []
  });
});

app.post('/api/auth/logout', (req, res) => {
  clearSessionCookie(res);

  res.json({
    success: true
  });
});

app.post('/api/bot/create-key', (req, res) => {
  const secret = req.headers['x-bot-secret'];

  if (
    !secret ||
    secret !== process.env.BOT_SECRET_KEY
  ) {
    return res.status(403).json({
      error: 'Unauthorized bot access.'
    });
  }

  const { discordId, points } = req.body;

  if (!discordId) {
    return res.status(400).json({
      error: 'Missing discordId'
    });
  }

  validApiKeys = loadJSON(KEYS_FILE, validApiKeys);

  const existingKey = Object.values(validApiKeys)
    .find(k => k.discordId === discordId);

  if (existingKey) {
    return res.status(400).json({
      error:
        'You have already generated an API Key! Keys are strictly limited to one per user.'
    });
  }

  const generatedKey =
    'RDT-' +
    crypto
      .randomBytes(8)
      .toString('hex')
      .toUpperCase();

  validApiKeys[generatedKey] = {
    points: Number(points) || 25,
    status: 'unused',
    discordId,
    createdAt: new Date().toISOString()
  };

  saveJSON(KEYS_FILE, validApiKeys);

  res.json({
    success: true,
    apiKey: generatedKey
  });
});

app.post('/api/user/init', (req, res) => {
  const bodyUserId = req.body?.userId;

  const authenticatedUser = getAuthenticatedUser(req);

  if (authenticatedUser) {
    const { userId, user } = authenticatedUser;

    return res.json({
      authenticated: true,
      userId,
      rdtpoints: Number(user.rdtpoints || 0),
      totalUsage: Number(user.totalUsage || 0),
      chats: user.chats || []
    });
  }

  if (!bodyUserId) {
    return res.status(400).json({
      error: 'Missing userId'
    });
  }

  const user = ensureUser(bodyUserId);

  res.json({
    authenticated: Boolean(user.authenticated),
    rdtpoints: Number(user.rdtpoints || 0),
    totalUsage: Number(user.totalUsage || 0),
    chats: user.chats || []
  });
});

app.post('/api/user/verify-key', (req, res) => {
  const { userId, apiKey } = req.body;

  if (!userId || !apiKey) {
    return res.status(400).json({
      error: 'Missing userId or apiKey'
    });
  }

  validApiKeys = loadJSON(KEYS_FILE, validApiKeys);
  usersDB = loadJSON(DB_FILE, usersDB);

  const keyData = validApiKeys[apiKey];

  if (!keyData) {
    return res.status(400).json({
      error:
        'Invalid API Key. Generate one from our Discord server.'
    });
  }

  if (
    keyData.status === 'used' &&
    keyData.usedBy !== userId
  ) {
    return res.status(400).json({
      error:
        'This API Key has already been redeemed by another account.'
    });
  }

  if (!usersDB[userId]) {
    usersDB[userId] = {
      rdtpoints: 50,
      totalUsage: 0,
      authenticated: false,
      lastKeyUsed: null,
      chats: []
    };
  }

  if (keyData.status === 'unused') {
    const bonusPoints =
      Number(keyData.points) || 25;

    usersDB[userId].rdtpoints =
      Number(usersDB[userId].rdtpoints || 0) +
      bonusPoints;

    keyData.status = 'used';
    keyData.usedBy = userId;
    keyData.usedAt = new Date().toISOString();
  }

  usersDB[userId].authenticated = true;

  usersDB[userId].lastKeyUsed = apiKey;

  usersDB[userId].lastAuthenticatedAt =
    new Date().toISOString();

  saveJSON(DB_FILE, usersDB);
  saveJSON(KEYS_FILE, validApiKeys);

  setSessionCookie(res, userId);

  res.json({
    success: true,
    authenticated: true,
    rdtpoints: Number(usersDB[userId].rdtpoints || 0),
    totalUsage: Number(usersDB[userId].totalUsage || 0)
  });
});

app.post('/api/user/save-chats', (req, res) => {
  const authenticatedUser =
    getAuthenticatedUser(req);

  if (!authenticatedUser) {
    return res.status(403).json({
      error: 'Not authenticated.'
    });
  }

  const { userId, chats } = req.body;

  if (userId !== authenticatedUser.userId) {
    return res.status(403).json({
      error: 'Invalid user session.'
    });
  }

  usersDB = loadJSON(DB_FILE, usersDB);

  if (!usersDB[userId]) {
    return res.status(404).json({
      error: 'User not found.'
    });
  }

  usersDB[userId].chats =
    Array.isArray(chats) ? chats : [];

  saveJSON(DB_FILE, usersDB);

  res.json({
    success: true
  });
});

app.post('/api/chat', async (req, res) => {
  const requestStartedAt = Date.now();

  try {
    const authenticatedUser =
      getAuthenticatedUser(req);

    if (!authenticatedUser) {
      return res.status(403).json({
        error:
          'Your session has expired. Please authenticate again.'
      });
    }

    const {
      history,
      message,
      files,
      model,
      effort
    } = req.body;

    const userId =
      authenticatedUser.userId;

    usersDB = loadJSON(DB_FILE, usersDB);

    const user = usersDB[userId];

    if (!user) {
      return res.status(403).json({
        error: 'User account not found.'
      });
    }

    const availablePoints =
      Number(user.rdtpoints || 0);

    if (availablePoints <= 0) {
      return res.status(400).json({
        error:
          'Insufficient RDT Points. Generate bonus keys in Discord!'
      });
    }

    const selectedModel =
      model || 'gemini-3.6-flash';

    const selectedEffort =
      normalizeEffort(effort);

    const provider =
      getModelProvider(selectedModel);

    let replyText = '';

    if (provider === 'openrouter') {
      replyText =
        await generateWithOpenRouter({
          model: selectedModel,
          history: Array.isArray(history)
            ? history
            : [],
          message: message || '',
          files: Array.isArray(files)
            ? files
            : [],
          effort: selectedEffort
        });
    } else {
      const formattedContents = [];

      if (Array.isArray(history)) {
        history.forEach(msg => {
          const role =
            msg.role === 'user'
              ? 'user'
              : 'model';

          const parts = [];

          if (msg.text) {
            parts.push({
              text: msg.text
            });
          }

          if (
            Array.isArray(msg.files)
          ) {
            msg.files.forEach(file => {
              if (!file?.data) {
                return;
              }

              const base64Data =
                file.data.includes(',')
                  ? file.data.split(',')[1]
                  : file.data;

              parts.push({
                inlineData: {
                  mimeType:
                    file.type ||
                    'image/png',
                  data: base64Data
                }
              });
            });
          }

          if (parts.length > 0) {
            formattedContents.push({
              role,
              parts
            });
          }
        });
      }

      const currentParts = [];

      if (message) {
        currentParts.push({
          text: message
        });
      }

      if (Array.isArray(files)) {
        files.forEach(file => {
          if (!file?.data) {
            return;
          }

          const base64Data =
            file.data.includes(',')
              ? file.data.split(',')[1]
              : file.data;

          currentParts.push({
            inlineData: {
              mimeType:
                file.type ||
                'image/png',
              data: base64Data
            }
          });
        });
      }

      if (currentParts.length > 0) {
        formattedContents.push({
          role: 'user',
          parts: currentParts
        });
      }

      if (
        formattedContents.length > 0 &&
        formattedContents[
          formattedContents.length - 1
        ].role === 'model'
      ) {
        formattedContents.pop();
      }

      replyText =
        await generateWithGemini({
          model: selectedModel,
          contents: formattedContents,
          effort: selectedEffort
        });
    }

    if (!replyText) {
      throw new Error(
        'The selected model returned an empty response.'
      );
    }

    const durationMs =
      Date.now() - requestStartedAt;

    const usageCost =
      calculateUsageCost(durationMs);

    if (
      Number(user.rdtpoints || 0) <
      usageCost
    ) {
      return res.status(400).json({
        error:
          'Not enough RDT Points to pay for this response.',
        requiredPoints: usageCost,
        remainingPoints:
          Number(user.rdtpoints || 0)
      });
    }

    user.rdtpoints = Number(
      (
        Number(user.rdtpoints || 0) -
        usageCost
      ).toFixed(2)
    );

    user.totalUsage =
      Number(user.totalUsage || 0) + 1;

    user.lastModel = selectedModel;
    user.lastEffort = selectedEffort;
    user.lastResponseDurationMs =
      durationMs;
    user.lastUsageCost =
      usageCost;

    saveJSON(DB_FILE, usersDB);

    res.json({
      reply: replyText,
      model: selectedModel,
      provider,
      effort: selectedEffort,
      durationMs,
      durationSeconds:
        Number((durationMs / 1000).toFixed(2)),
      usageCost,
      remainingPoints:
        user.rdtpoints,
      totalUsage:
        user.totalUsage
    });

  } catch (error) {
    console.error('API Error:', error);

    res.status(500).json({
      error:
        error?.message ||
        'Failed to generate response.'
    });
  }
});

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    geminiConfigured: Boolean(GEMINI_API_KEY),
    openrouterConfigured:
      Boolean(OPENROUTER_API_KEY),
    time: new Date().toISOString()
  });
});

app.listen(PORT, () => {
  console.log(
    `Server active on port ${PORT}`
  );
});
