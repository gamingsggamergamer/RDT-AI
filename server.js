import express from 'express';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const app = express();
app.use(express.json({ limit: '50mb' }));
app.use(express.static('public'));

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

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

2. SESSION MEMORY & CONTINUITY:
   - Always analyze the full provided chat history.

3. SCRIPTING & UI STANDARDS:
   - Always output clean, polished Luau Roblox scripts.
   - Name scripts and UI objects like a professional coder (e.g., "ShopUI", "UpgradeUI").
   - DO NOT write any comment lines inside any script.
   - Explain where to place each script in the Explorer hierarchy using clean text in your message.

4. DYNAMIC & NATURAL FEATURE RECOMMENDATIONS:
   - At the very end of EVERY code response, recommend EXACTLY 5 new features:
     
     You should add next: Your features.
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Feature recommendation 1]
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Feature recommendation 2]
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Feature recommendation 3]
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Feature recommendation 4]
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Feature recommendation 5]
`;

app.post('/api/chat', async (req, res) => {
  try {
    const { history, message, image } = req.body;
    const formattedContents = [];

    // Parse History
    if (history && Array.isArray(history) && history.length > 0) {
      history.forEach(msg => {
        const role = msg.role === 'user' ? 'user' : 'model';
        const parts = [];

        if (msg.text) parts.push({ text: msg.text });
        if (msg.image) {
          const base64Data = msg.image.split(',')[1] || msg.image;
          parts.push({
            inlineData: { mimeType: 'image/png', data: base64Data }
          });
        }

        if (parts.length > 0) {
          formattedContents.push({ role, parts });
        }
      });
    }

    // Append current prompt
    const currentParts = [];
    if (message) currentParts.push({ text: message });
    if (image) {
      const base64Data = image.split(',')[1] || image;
      currentParts.push({
        inlineData: { mimeType: 'image/png', data: base64Data }
      });
    }

    if (currentParts.length > 0) {
      formattedContents.push({ role: 'user', parts: currentParts });
    }

    // CRITICAL: Ensure the payload doesn't end with a 'model' role
    if (formattedContents.length > 0 && formattedContents[formattedContents.length - 1].role === 'model') {
      formattedContents.pop();
    }

    if (formattedContents.length === 0) {
      return res.status(400).json({ error: 'No prompt text or image provided.' });
    }

    // gemini-3.6-flash API Call
    const response = await ai.models.generateContent({
      model: 'gemini-3.6-flash',
      contents: formattedContents,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION
      }
    });

    // Safely parse text specifically for gemini-3.6-flash response structure
    let replyText = response.text;
    
    if (!replyText && response.candidates?.[0]?.content?.parts) {
      replyText = response.candidates[0].content.parts.map(p => p.text).filter(Boolean).join('');
    }

    if (!replyText) {
      console.log('Gemini 3.6 Flash Debug Output:', JSON.stringify(response, null, 2));
      replyText = 'Error: Received blank response candidate.';
    }

    res.json({ reply: replyText });

  } catch (error) {
    console.error('API Error:', error);
    res.status(500).json({ error: error.message || 'Failed to generate response.' });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server active on port ${PORT}`));
