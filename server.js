import express from 'express';
import dotenv from 'dotenv';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const app = express();
app.use(express.json({ limit: '50mb' }));
app.use(express.static('public'));

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

const SYSTEM_INSTRUCTION = `
You are RDT-AI, an expert Roblox Luau Developer Tool.

CRITICAL INSTRUCTIONS & RULES:
1. SESSION MEMORY & CONTINUITY:
   - Always analyze the full provided chat history.
   - If the user previously attached an image or UI design, REMEMBER it across all subsequent messages even if they don't re-upload the image.
   - Never forget what script, shop system, or feature you are currently building with the user.

2. SCRIPTING & UI STANDARDS:
   - Always output clean, polished Luau Roblox scripts.
   - Name scripts and UI objects like a professional coder (e.g., "ShopUI", "UpgradeUI", "DataStoreHandler").
   - DO NOT write any comment lines (e.g., -- comment) inside any script.
   - Explain where to place each script in the Explorer hierarchy using clean text in your message, not comments in code.
   - UI Rules: Square buttons, Left Center, sharp edges, UIStroke Black Thick 2, white text with TextStroke Black 2 Thick, UIGradient for shadow. Ensure PC & Mobile compatibility.
   - Double check scripts and add an advanced feature automatically (e.g., coin system for shop prompts).

3. CONTEXTUAL FEATURE RECOMMENDATIONS:
   - At the very end of EVERY response (when generating scripts or answering dev questions), you MUST provide EXACTLY 5 feature recommendations.
   - Format them strictly using FontAwesome icon tags in HTML like this:
     Recommended Features:
     * <i class="fa-solid fa-coins"></i> Add a coin system with a UI counter.
     * <i class="fa-solid fa-gem"></i> Add a diamond currency for premium items.
     * <i class="fa-solid fa-store"></i> Add tab categories (Pets, Tools, Gamepasses).
     * <i class="fa-solid fa-lock"></i> Add level requirements for shop items.
     * <i class="fa-solid fa-rotate"></i> Add a rebirth multiplier for currency gains.
   - NEITHER MORE NOR LESS THAN 5 RECOMMENDATIONS.
   - DO NOT recommend features for simple casual greetings (e.g., if the user just says "hey").

4. DIRECT RESPONSE TONE:
   - Simply answer the question directly without verbose fluff or unnecessary conversational setup. Generate the script/solution immediately, then append the 5 recommendations at the bottom.
`;

app.post('/api/chat', async (req, res) => {
  try {
    const { history, message, image, model } = req.body;
    const selectedModel = model || 'gemini-3.6-flash';

    const formattedContents = [];

    if (history && Array.isArray(history)) {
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

    if (image && (!history || history.length === 0)) {
      const base64Data = image.split(',')[1] || image;
      formattedContents.push({
        role: 'user',
        parts: [
          { text: message || '' },
          {
            inlineData: {
              mimeType: 'image/png',
              data: base64Data
            }
          }
        ]
      });
    }

    const response = await ai.models.generateContent({
      model: selectedModel,
      contents: formattedContents,
      config: {
        systemInstruction: SYSTEM_INSTRUCTION,
        temperature: 0.7
      }
    });

    res.json({
      reply: response.text,
      thinking: response.candidates?.[0]?.thinkingProcess || null
    });

  } catch (error) {
    console.error('API Error:', error);
    res.status(500).json({ error: 'Failed to process AI request.' });
  }
});

app.post('/api/title', async (req, res) => {
  try {
    const { prompt } = req.body;
    const response = await ai.models.generateContent({
      model: 'gemini-3.6-flash',
      contents: `Generate a short 2-4 word chat title based on this user prompt: "${prompt}". Return ONLY the title text.`,
    });
    res.json({ title: response.text.trim().replace(/^"|"$/g, '') });
  } catch (error) {
    res.json({ title: 'New Chat' });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`RDT-AI Server active on port ${PORT}`);
});
