const express = require('express');
const path = require('path');
const fs = require('fs');
const { GoogleGenAI } = require('@google/genai');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '10mb' }));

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
  res.send(`
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>RDT-AI // Command Engine</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@300;400;600;700&family=Space+Grotesk:wght@400;600;700&display=swap');

    :root {
      --bg-dark: #05070a;
      --bg-panel: #0d1117;
      --bg-card: #161b22;
      --border-main: #21262d;
      --border-bright: #30363d;
      --accent-neon: #00f0ff;
      --accent-glow: rgba(0, 240, 255, 0.15);
      --accent-green: #00ff66;
      --text-main: #f0f6fc;
      --text-dim: #8b949e;
      --font-mono: 'JetBrains Mono', monospace;
      --font-sans: 'Space Grotesk', sans-serif;
    }

    * { box-sizing: border-box; margin: 0; padding: 0; font-family: var(--font-sans); }

    body {
      background-color: var(--bg-dark);
      color: var(--text-main);
      height: 100vh;
      display: flex;
      flex-direction: column;
      overflow: hidden;
      background-image: 
        linear-gradient(rgba(0, 240, 255, 0.02) 1px, transparent 1px),
        linear-gradient(90deg, rgba(0, 240, 255, 0.02) 1px, transparent 1px);
      background-size: 24px 24px;
    }

    /* AUTH MODAL SYSTEM */
    #auth-overlay {
      position: fixed;
      inset: 0;
      background: rgba(5, 7, 10, 0.95);
      backdrop-filter: blur(10px);
      z-index: 999;
      display: flex;
      align-items: center;
      justify-content: center;
    }

    .auth-box {
      width: 380px;
      background: var(--bg-panel);
      border: 1px solid var(--border-bright);
      padding: 32px;
      box-shadow: 0 0 30px rgba(0,0,0,0.8), 0 0 15px var(--accent-glow);
    }

    .auth-title {
      font-family: var(--font-mono);
      font-size: 16px;
      font-weight: 700;
      letter-spacing: 2px;
      color: #fff;
      margin-bottom: 8px;
      text-transform: uppercase;
    }

    .auth-sub {
      font-size: 12px;
      color: var(--text-dim);
      margin-bottom: 24px;
    }

    .auth-input {
      width: 100%;
      background: var(--bg-dark);
      border: 1px solid var(--border-main);
      padding: 12px;
      color: #fff;
      font-family: var(--font-mono);
      font-size: 13px;
      margin-bottom: 16px;
      outline: none;
    }

    .auth-input:focus {
      border-color: var(--accent-neon);
    }

    /* HEADER WORKBENCH */
    header {
      height: 56px;
      background: var(--bg-panel);
      border-bottom: 1px solid var(--border-main);
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0 24px;
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
    }

    .brand-square {
      width: 10px;
      height: 10px;
      background: var(--accent-neon);
      box-shadow: 0 0 10px var(--accent-neon);
    }

    .brand h1 {
      font-family: var(--font-mono);
      font-size: 14px;
      font-weight: 700;
      letter-spacing: 1.5px;
      color: #fff;
    }

    .stats-bar {
      display: flex;
      align-items: center;
      gap: 20px;
    }

    .rdtpts-badge {
      background: var(--bg-card);
      border: 1px solid var(--border-bright);
      padding: 6px 12px;
      font-family: var(--font-mono);
      font-size: 11px;
      color: var(--accent-neon);
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .rdtpts-badge span { color: #fff; font-weight: 700; }

    select {
      background: var(--bg-card);
      border: 1px solid var(--border-bright);
      color: var(--text-main);
      font-family: var(--font-mono);
      font-size: 12px;
      padding: 6px 12px;
      outline: none;
      cursor: pointer;
    }

    select:hover { border-color: var(--accent-neon); }

    /* CHAT VIEWPORT */
    #chat-viewport {
      flex: 1;
      overflow-y: auto;
      padding: 24px;
      display: flex;
      flex-direction: column;
      gap: 16px;
    }

    #chat-viewport::-webkit-scrollbar { width: 4px; }
    #chat-viewport::-webkit-scrollbar-thumb { background: var(--border-bright); }

    .msg {
      max-width: 85%;
      padding: 16px 20px;
      font-size: 13px;
      line-height: 1.6;
      border-radius: 0px;
    }

    .msg.user {
      align-self: flex-end;
      background: var(--bg-card);
      border: 1px solid var(--border-bright);
      border-left: 3px solid var(--accent-neon);
      color: #fff;
    }

    .msg.ai {
      align-self: flex-start;
      background: var(--bg-panel);
      border: 1px solid var(--border-main);
      border-left: 3px solid var(--border-bright);
      color: var(--text-main);
    }

    .code-wrapper {
      position: relative;
      margin: 12px 0;
    }

    pre {
      background: #030406;
      border: 1px solid var(--border-main);
      padding: 16px;
      overflow-x: auto;
      font-family: var(--font-mono);
      font-size: 12px;
      color: #79c0ff;
    }

    .copy-btn {
      position: absolute;
      top: 8px;
      right: 8px;
      background: var(--bg-card);
      border: 1px solid var(--border-bright);
      color: var(--text-dim);
      font-family: var(--font-mono);
      font-size: 10px;
      padding: 4px 8px;
      cursor: pointer;
    }

    .copy-btn:hover {
      color: #fff;
      border-color: var(--accent-neon);
    }

    /* INPUT FIELD */
    .input-container {
      padding: 16px 24px;
      background: var(--bg-panel);
      border-top: 1px solid var(--border-main);
    }

    .input-bar {
      display: flex;
      gap: 10px;
      background: var(--bg-dark);
      border: 1px solid var(--border-bright);
      padding: 4px;
    }

    .input-bar:focus-within {
      border-color: var(--accent-neon);
    }

    input[type="text"] {
      flex: 1;
      background: transparent;
      border: none;
      padding: 10px 14px;
      color: #fff;
      font-family: var(--font-mono);
      font-size: 13px;
      outline: none;
    }

    .btn-square {
      background: var(--bg-card);
      border: 1px solid var(--border-bright);
      color: #fff;
      font-family: var(--font-mono);
      font-size: 11px;
      font-weight: 700;
      padding: 0 24px;
      cursor: pointer;
      letter-spacing: 1px;
      border-radius: 0px;
    }

    .btn-square:hover {
      background: var(--accent-neon);
      color: #000;
      border-color: var(--accent-neon);
      box-shadow: 0 0 12px var(--accent-glow);
    }
  </style>
</head>
<body>

  <!-- LOGIN SYSTEM OVERLAY -->
  <div id="auth-overlay">
    <div class="auth-box">
      <div class="auth-title">RDT-AI System Auth</div>
      <div class="auth-sub">Enter developer handle to sync daily RDTPTS</div>
      <input type="text" id="username-field" class="auth-input" placeholder="Developer Handle..." autocomplete="off">
      <button class="btn-square" style="width: 100%; padding: 12px 0;" onclick="authenticateUser()">AUTHENTICATE</button>
    </div>
  </div>

  <header>
    <div class="brand">
      <div class="brand-square"></div>
      <h1>RDT-AI // WORKBENCH</h1>
    </div>
    <div class="stats-bar">
      <div class="rdtpts-badge">
        RDTPTS: <span id="pts-display">100</span> / 100
      </div>
      <select id="model-select">
        <option value="gemini-2.5-flash">Gemini 2.5 Flash [Low Latency]</option>
        <option value="gemini-2.5-pro">Gemini 2.5 Pro [High Precision]</option>
      </select>
    </div>
  </header>

  <div id="chat-viewport">
    <div class="msg ai">
      <strong>RDT-AI:</strong> System online. Authenticate to allocate 100 daily RDTPTS.
    </div>
  </div>

  <div class="input-container">
    <div class="input-bar">
      <input type="text" id="user-input" placeholder="Enter prompt or Luau architectural parameters..." autocomplete="off">
      <button class="btn-square" onclick="sendMessage()">EXECUTE</button>
    </div>
  </div>

  <script>
    let activeUser = localStorage.getItem('rdt_user') || null;
    let rdtPts = 100;

    function checkAuth() {
      if (activeUser) {
        document.getElementById('auth-overlay').style.display = 'none';
        initDailyPoints();
      }
    }

    function authenticateUser() {
      const handle = document.getElementById('username-field').value.trim();
      if (!handle) return;
      activeUser = handle;
      localStorage.setItem('rdt_user', handle);
      document.getElementById('auth-overlay').style.display = 'none';
      initDailyPoints();
    }

    function initDailyPoints() {
      const lastReset = localStorage.getItem('rdt_reset_date');
      const today = new Date().toDateString();

      if (lastReset !== today) {
        rdtPts = 100;
        localStorage.setItem('rdt_reset_date', today);
        localStorage.setItem('rdt_pts_' + activeUser, 100);
      } else {
        const savedPts = localStorage.getItem('rdt_pts_' + activeUser);
        rdtPts = savedPts !== null ? parseInt(savedPts) : 100;
      }
      updatePtsUI();
    }

    function updatePtsUI() {
      document.getElementById('pts-display').innerText = rdtPts;
      localStorage.setItem('rdt_pts_' + activeUser, rdtPts);
    }

    document.getElementById('user-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') sendMessage();
    });

    async function sendMessage() {
      if (!activeUser) return;
      if (rdtPts <= 0) {
        alert('Insufficient RDTPTS. Your daily limit (100 RDTPTS) will reset tomorrow.');
        return;
      }

      const input = document.getElementById('user-input');
      const text = input.value.trim();
      const model = document.getElementById('model-select').value;
      if (!text) return;

      const viewport = document.getElementById('chat-viewport');
      
      const userDiv = document.createElement('div');
      userDiv.className = 'msg user';
      userDiv.innerHTML = \`<strong>\${activeUser.toUpperCase()}:</strong> \${escapeHtml(text)}\`;
      viewport.appendChild(userDiv);

      input.value = '';
      viewport.scrollTop = viewport.scrollHeight;

      rdtPts -= 1;
      updatePtsUI();

      const aiDiv = document.createElement('div');
      aiDiv.className = 'msg ai';
      aiDiv.innerHTML = \`<strong>RDT-AI:</strong> Compiling response pipeline...\`;
      viewport.appendChild(aiDiv);
      viewport.scrollTop = viewport.scrollHeight;

      try {
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: text, model: model })
        });

        const data = await res.json();
        aiDiv.innerHTML = \`<strong>RDT-AI:</strong> \${formatMarkdown(data.reply)}\`;
      } catch (err) {
        aiDiv.innerHTML = \`<strong>RDT-AI:</strong> System error or key refusal.\`;
      }
      
      viewport.scrollTop = viewport.scrollHeight;
    }

    function escapeHtml(str) {
      return str.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    }

    function formatMarkdown(text) {
      return text
        .replace(/```luau([\s\S]*?)```/g, (match, p1) => {
          return \`<div class="code-wrapper"><button class="copy-btn" onclick="copyCode(this)">COPY</button><pre><code>\${escapeHtml(p1.trim())}</code></pre></div>\`;
        })
        .replace(/```([\s\S]*?)```/g, (match, p1) => {
          return \`<div class="code-wrapper"><button class="copy-btn" onclick="copyCode(this)">COPY</button><pre><code>\${escapeHtml(p1.trim())}</code></pre></div>\`;
        })
        .replace(/\n/g, '<br>');
    }

    function copyCode(btn) {
      const code = btn.nextElementSibling.innerText;
      navigator.clipboard.writeText(code);
      btn.innerText = 'COPIED';
      setTimeout(() => { btn.innerText = 'COPY'; }, 2000);
    }

    checkAuth();
  </script>
</body>
</html>
  `);
});

app.listen(PORT, () => {
  console.log(`RDT-AI Engine operational on port ${PORT}`);
});
