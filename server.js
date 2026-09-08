const express = require('express');
const path = require('path');
const fs = require('fs');
const { GoogleGenAI } = require('@google/genai');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

const GEMINI_KEYS = [
  process.env.GEMINI_API_KEY,
  process.env.GEMINI_API_KEY_BACKUP
].filter(Boolean);

let currentKeyIndex = 0;

function getGeminiClient() {
  const apiKey = GEMINI_KEYS[currentKeyIndex] || process.env.GEMINI_API_KEY;
  return new GoogleGenAI({ apiKey });
}

function rotateGeminiKey() {
  if (GEMINI_KEYS.length > 1) {
    currentKeyIndex = (currentKeyIndex + 1) % GEMINI_KEYS.length;
  }
}

let assetsData = {};
try {
  const rawAssets = fs.readFileSync(path.join(__dirname, 'assets.json'), 'utf8');
  assetsData = JSON.parse(rawAssets);
} catch (err) {
  assetsData = {};
}

const SYSTEM_PROMPT = `
You are RDT-AI, an expert Roblox Luau Developer and UI Systems Architect.

STRICT FORMATTING & RESPONSE RULES:
1. NEVER output "User Safety: Safe", "User Safety: Unsafe", or meta text.
2. DO NOT write comment lines inside Luau scripts. Keep code blocks clean.
3. ALWAYS explain in text where to put the script and what the Explorer structure looks like.
4. Name scripts and UI objects professionally (e.g., "ShopUI", "ShopController").
5. Follow exact visual guidelines: square buttons, left-center aligned, sharp edges, UIStroke (Black, thickness 2), text always white with black 2px stroke, UIGradient shadow overlay.

Asset Catalog:
${JSON.stringify(assetsData, null, 2)}

At the end of every response, recommend next features starting with: "You should add next: ".
`;

app.get('/health', (req, res) => {
  res.status(200).send('OK');
});

app.post('/api/chat', async (req, res) => {
  try {
    const { message, image, model } = req.body;
    const selectedModel = model || 'gemini-2.5-flash';

    const contents = [];
    if (image) {
      const base64Data = image.split(',')[1] || image;
      const mimeType = image.split(';')[0].split(':')[1] || 'image/png';
      contents.push({ inlineData: { mimeType, data: base64Data } });
    }
    contents.push(message || 'Analyze this prompt.');

    try {
      const ai = getGeminiClient();
      const response = await ai.models.generateContent({
        model: selectedModel,
        contents: contents,
        config: { systemInstruction: SYSTEM_PROMPT }
      });
      return res.json({ reply: response.text });
    } catch (primaryErr) {
      rotateGeminiKey();
      const aiBackup = getGeminiClient();
      const retryResponse = await aiBackup.models.generateContent({
        model: selectedModel,
        contents: contents,
        config: { systemInstruction: SYSTEM_PROMPT }
      });
      return res.json({ reply: retryResponse.text });
    }
  } catch (error) {
    res.status(500).json({ reply: 'Execution halted. Key authorization failure or model error.' });
  }
});

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.listen(PORT, () => {
  console.log(`RDT-AI Engine operational on port ${PORT}`);
});
