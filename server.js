const express = require('express');
const path = require('path');
const fs = require('fs');
const { GoogleGenAI } = require('@google/genai');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '20mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const GEMINI_KEYS = [
  process.env.GEMINI_API_KEY,
  process.env.GEMINI_API_KEY_BACKUP
].filter(Boolean);

let currentKeyIndex = 0;

function getGeminiClient() {
  const apiKey = GEMINI_KEYS[currentKeyIndex] || process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error("Missing GEMINI_API_KEY in environment variables.");
  }
  return new GoogleGenAI({ apiKey });
}

function rotateGeminiKey() {
  if (GEMINI_KEYS.length > 1) {
    currentKeyIndex = (currentKeyIndex + 1) % GEMINI_KEYS.length;
    console.log(`Rotated API key slot to index: ${currentKeyIndex}`);
  }
}

let assetsData = {};
try {
  const rawAssets = fs.readFileSync(path.join(__dirname, 'assets.json'), 'utf8');
  assetsData = JSON.parse(rawAssets);
} catch (err) {
  console.warn("Could not load assets.json, defaulting to empty catalog.");
  assetsData = {};
}

const SYSTEM_PROMPT = `
You are RDT-AI, an expert Roblox Luau Developer and UI Systems Architect.

STRICT FORMATTING & RESPONSE RULES:
1. NEVER output "User Safety: Safe", "User Safety: Unsafe", or meta text.
2. DO NOT write comment lines inside Luau scripts.
3. ALWAYS explain in text where to put the script and what the Explorer structure looks like.
4. Name scripts and UI objects professionally (e.g., "ShopUI", "ShopController").
5. Visual UI Rules: Square buttons, Left-Center aligned, sharp edges, UIStroke (Black, thickness 2), text white with black 2px stroke, UIGradient shadow overlay.

Asset Catalog:
${JSON.stringify(assetsData, null, 2)}

At the end of every response, recommend next features starting with: "You should add next: ".
`;

app.use((req, res, next) => {
  req.startTime = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - req.startTime;
    console.log(`[LATENCY] ${req.method} ${req.originalUrl} - ${res.statusCode} (${duration}ms)`);
  });
  next();
});

app.get('/health', (req, res) => {
  res.status(200).send('OK');
});

app.post('/api/title', async (req, res) => {
  try {
    const { prompt } = req.body;
    if (!prompt) return res.json({ title: 'New System' });

    const ai = getGeminiClient();
    const response = await ai.models.generateContent({
      model: 'gemini-3.6-flash',
      contents: `Generate a concise 2 to 4 word chat title summarizing this user request. Return ONLY the title text without quotes, markdown, or punctuation.\n\nUser Request: ${prompt}`
    });

    const title = response.text ? response.text.trim().replace(/["']/g, '') : 'Roblox System';
    return res.json({ title: title.substring(0, 26) });
  } catch (err) {
    return res.json({ title: 'Roblox System' });
  }
});

app.post('/api/chat', async (req, res) => {
  try {
    const { message, image, model } = req.body;
    let selectedModel = model || 'gemini-3.6-flash';

    const contents = [];
    if (image) {
      const base64Data = image.split(',')[1] || image;
      const mimeType = image.split(';')[0].split(':')[1] || 'image/png';
      contents.push({ inlineData: { mimeType, data: base64Data } });
    }
    contents.push(message || 'Analyze this prompt.');

    async function generateWithFallback(targetModel) {
      try {
        const ai = getGeminiClient();
        const response = await ai.models.generateContent({
          model: targetModel,
          contents: contents,
          config: { systemInstruction: SYSTEM_PROMPT }
        });
        return response.text;
      } catch (primaryErr) {
        console.error(`Error with model ${targetModel}:`, primaryErr.message);

        if (primaryErr.message && primaryErr.message.includes('404') && targetModel !== 'gemini-3.6-flash') {
          console.warn("Model not found. Falling back to gemini-3.6-flash...");
          return generateWithFallback('gemini-3.6-flash');
        }

        rotateGeminiKey();
        const aiBackup = getGeminiClient();
        const retryResponse = await aiBackup.models.generateContent({
          model: targetModel,
          contents: contents,
          config: { systemInstruction: SYSTEM_PROMPT }
        });
        return retryResponse.text;
      }
    }

    const responseText = await generateWithFallback(selectedModel);

    const thoughtMatch = responseText.match(/<think>([\s\S]*?)<\/think>/i);
    let thinkingText = thoughtMatch ? thoughtMatch[1].trim() : "Analyzing system architecture and Luau syntax structures...";
    let cleanReply = responseText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();

    return res.json({ 
      reply: cleanReply || responseText,
      thinking: thinkingText
    });

  } catch (error) {
    console.error("API Chat Failure:", error);
    res.status(500).json({ 
      error: true,
      reply: `Execution halted. ${error.message || 'Key authorization failure or model error.'}` 
    });
  }
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`RDT-AI Engine operational on port ${PORT}`);
});
