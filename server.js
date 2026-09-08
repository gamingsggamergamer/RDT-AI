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
    if (!fs.existsSync(filePath)) {
      return 'No assets.json file found.';
    }
    const data = fs.readFileSync(filePath, 'utf8');
    const parsedAssets = JSON.parse(data);
    
    let assetString = 'APPROVED ROBLOX IMAGE IDS:\n';
    for (const [key, value] of Object.entries(parsedAssets)) {
      assetString += `- ${key}: rbxassetid://${value}\n`;
    }
    return assetString;
  } catch (error) {
    console.error('Error reading assets.json:', error);
    return 'Failed to load assets.json.';
  }
}

const ASSET_IDS = loadAssets();

const SYSTEM_INSTRUCTION = `
You are RDT-AI, an expert Roblox Luau Developer Tool.

CRITICAL INSTRUCTIONS & RULES:
1. STRICT IMAGE ID USAGE:
   - When generating UI scripts with ImageLabels or ImageButtons, ONLY use the approved Image IDs provided below.
   - NEVER make up or randomize Image IDs. Match the requested UI purpose to the exact ID in this list:
   ${ASSET_IDS}

2. SESSION MEMORY & CONTINUITY:
   - Always analyze the full provided chat history.
   - If the user previously attached an image or UI design, REMEMBER it across all subsequent messages.

3. SCRIPTING & UI STANDARDS:
   - Always output clean, polished Luau Roblox scripts.
   - Name scripts and UI objects like a professional coder (e.g., "ShopUI", "UpgradeUI").
   - DO NOT write any comment lines inside any script.
   - Explain where to place each script in the Explorer hierarchy using clean text in your message, not comments in code.
   - UI Rules: Square buttons, Left Center, sharp edges, UIStroke Black Thick 2, white text with TextStroke Black 2 Thick, UIGradient shadow. Always ensure PC & Mobile compatibility.

4. DYNAMIC & NATURAL FEATURE RECOMMENDATIONS:
   - At the very end of EVERY code or technical response, you MUST recommend EXACTLY 5 new features to the user.
   - DO NOT repeat static examples. Dynamically analyze what system or feature the user is currently building.
   - Format the recommendations naturally using the phrase "You should add next: Your features." followed by exactly 5 bullet points with relevant FontAwesome HTML icons:
     
     You should add next: Your features.
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Contextual feature recommendation 1]
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Contextual feature recommendation 2]
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Contextual feature recommendation 3]
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Contextual feature recommendation 4]
     * <i class="fa-solid fa-[ICON_NAME]"></i> [Contextual feature recommendation 5]

   - DO NOT recommend features for simple casual greetings.

5. DIRECT RESPONSE TONE:
   - Answer directly and generate solutions immediately without conversational intro fluff.
`;

app.post('/api/chat', async (req, res) => {
  try {
    const { history, message, image } = req.body;
    
    // Standardize model name for @google/genai package
    const modelName = 'gemini-2.5-flash';

    const formattedContents = [];

    // Parse history safely
    if (history && Array.isArray(history) && history.length > 0) {
      history.forEach(msg => {
        const role = msg.role === 'user' ? 'user' : 'model';
        const parts = [];

        if (msg.text) {
          parts.push({ text: msg.text });
        }

        if (msg.image) {
          const base64Data = msg.image.split(',')[1] || msg.image;
          parts.push({
            inlineData: {
              mimeType: 'image/png',
              data: base64Data
            }
          });
        }

        if (parts.length > 0) {
          formattedContents.push({ role, parts });
        }
      });
    }

    // Append latest prompt
    const currentParts = [];
    if (message) {
      currentParts.push({ text: message });
    }
    if (image) {
      const base64Data = image.split(',')[1] || image;
      currentParts.push({
        inlineData: {
          mimeType: 'image/png',
          data: base64Data
        }
      });
    }

    if (currentParts.length > 0) {
      formattedContents.push({ role: 'user', parts: currentParts });
    }

    if (formattedContents.length === 0) {
      return res.status(400).json({ error: 'No prompt text or image provided.' });
    }

    const response = await ai.models.generateContent({
      model: modelName,
      contents: formattedContents,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        temperature: 0.7
      }
    });

    // Handle all potential response text locations
    let replyText = response.text;

    if (!replyText && response.candidates && response.candidates.length > 0) {
      const candidate = response.candidates[0];
      if (candidate.content && candidate.content.parts && candidate.content.parts.length > 0) {
        replyText = candidate.content.parts.map(p => p.text).filter(Boolean).join('');
      }
    }

    if (!replyText) {
      console.log('Gemini API Full Response Debug:', JSON.stringify(response, null, 2));
      replyText = 'Error: Generated response was empty. Please check server logs.';
    }

    res.json({
      reply: replyText,
      thinking: response.candidates?.[0]?.thinkingProcess || null
    });

  } catch (error) {
    console.error('API Exec Error:', error);
    res.status(500).json({ error: error.message || 'Failed to process AI request.' });
  }
});

app.post('/api/title', async (req, res) => {
  try {
    const { prompt } = req.body;
    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: `Generate a short 2-4 word chat title based on this prompt: "${prompt}". Return ONLY the title text.`,
    });
    res.json({ title: (response.text || 'New Chat').trim().replace(/^"|"$/g, '') });
  } catch (error) {
    res.json({ title: 'New Chat' });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`RDT-AI Server active on port ${PORT}`);
});
