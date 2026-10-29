require('dotenv').config();

const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const IS_PROD = process.env.NODE_ENV === 'production';
// Keep the signing key stable across restarts/deploys when the data disk persists.
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data', 'db.json');
function loadSessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  const secretFile = `${DATA_FILE}.session-secret`;
  try {
    fs.mkdirSync(path.dirname(secretFile), { recursive: true });
    if (fs.existsSync(secretFile)) return fs.readFileSync(secretFile, 'utf8').trim();
    const secret = crypto.randomBytes(48).toString('hex');
    fs.writeFileSync(secretFile, secret, { mode: 0o600, flag: 'wx' });
    return secret;
  } catch {
    console.warn('SESSION_SECRET unavailable from persistent storage; set SESSION_SECRET in production.');
    return crypto.randomBytes(48).toString('hex');
  }
}
const SESSION_SECRET = loadSessionSecret();
const AI_BASE_URL = (process.env.AI_BASE_URL || '').replace(/\/$/, '');
const AI_API_KEY = process.env.AI_API_KEY || '';
const ATTACH_IMAGES = process.env.ATTACH_IMAGES === 'true';
const SHELL_ENABLED = process.env.ENABLE_SHELL === 'true';
const SHELL_ALLOW = (process.env.SHELL_ALLOW || 'ls,pwd,rojo,selene,stylua')
  .split(',').map((s) => s.trim()).filter(Boolean);

const INSTRUCTION_FILE = path.join(__dirname, 'instruction.md');
const EXAMPLES_DIR = path.join(__dirname, 'image_examples');
const WORKSPACE_DIR = process.env.WORKSPACE_DIR || path.join(__dirname, 'workspace');

const STARTING_CREDITS = 75;
const CREDITS_PER_MINUTE = 1;
const SESSION_DAYS = 365;
const MAX_EXAMPLES = 12;

const MODELS = [
  'free/kimi-k3',
  'free/muse-spark-1.3',
  'free/deepseek-v4.1-flash',
  'free/glm-5.3-flash',
  'free/minimax-m3.1-flash',
  'free/glm-5.3',
  'free/gemini-3.8-flash',
  'free/deepseek-v4-pro-0813',
  'free/gpt-6-luna',
  'free/glm-5.3-flashx',
  'free/mimo-v2.6-pro',
  'free/jev-1.13',
];
const DEFAULT_MODEL = 'free/gemini-3.8-flash';
const RECOMMENDED = [
  { id: 'free/gemini-3.8-flash', name: 'Gemini 3.8 Flash', note: 'Quick replies, uses fewer credits' },
  { id: 'free/deepseek-v4-pro-0813', name: 'DeepSeek Pro', note: 'Better on long scripts, slower' },
  { id: 'free/kimi-k3', name: 'Kimi K3', note: 'Handles big files and long chats' },
];

/* ---------- storage ---------- */

const db = {
  data: { users: {} },
  timer: null,
  load() {
    try {
      this.data = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    } catch {
      // first run, nothing saved yet
    }
    if (!this.data.users) this.data.users = {};
  },
  save() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
      const tmp = `${DATA_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, DATA_FILE);
    }, 250);
  },
  get(id) {
    return this.data.users[id] || null;
  },
  byEmail(email) {
    return Object.values(this.data.users).find((u) => u.email === email) || null;
  },
  byProvider(provider, providerId) {
    return Object.values(this.data.users).find((u) => u.providers?.[provider] === providerId) || null;
  },
  put(user) {
    this.data.users[user.id] = user;
    this.save();
    return user;
  },
};
db.load();

const round = (n, places = 4) => Math.round(n * 10 ** places) / 10 ** places;

function findOrCreateUser({ provider, providerId, email, name, avatar }) {
  providerId = String(providerId);
  email = email ? email.toLowerCase() : null;

  let user = db.byProvider(provider, providerId) || (email && db.byEmail(email));
  let created = false;

  if (!user) {
    created = true;
    user = {
      id: crypto.randomUUID(),
      email,
      name: name || (email ? email.split('@')[0] : 'Developer'),
      avatar: avatar || null,
      credits: STARTING_CREDITS,
      providers: {},
      usage: [],
      actions: [],
      createdAt: Date.now(),
    };
  }

  user.providers = { ...user.providers, [provider]: providerId };
  if (!user.avatar && avatar) user.avatar = avatar;
  db.put(user);
  return { user, created };
}

function publicUser(u) {
  return {
    id: u.id,
    email: u.email,
    name: u.name,
    avatar: u.avatar,
    tokens: round(u.credits, 2),
    providers: Object.keys(u.providers || {}),
  };
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function checkPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const test = crypto.scryptSync(password, salt, 64);
  return crypto.timingSafeEqual(test, Buffer.from(hash, 'hex'));
}

/* ---------- sessions ---------- */

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  return `${body}.${mac}`;
}

function verify(token) {
  if (!token || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  const expected = crypto.createHmac('sha256', SESSION_SECRET).update(body).digest('base64url');
  if (mac.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString());
    return payload.exp > Date.now() ? payload : null;
  } catch {
    return null;
  }
}

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function setCookie(res, name, value, maxAgeSeconds) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (IS_PROD) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

function startSession(res, user) {
  const exp = Date.now() + SESSION_DAYS * 86400000;
  setCookie(res, 'rdt_session', sign({ uid: user.id, exp }), SESSION_DAYS * 86400);
}

function requireUser(req, res, next) {
  const session = verify(parseCookies(req.headers.cookie).rdt_session);
  const user = session && db.get(session.uid);
  if (!user) return res.status(401).json({ error: 'Not signed in' });
  req.user = user;
  next();
}

/* ---------- app ---------- */

const app = express();
app.set('trust proxy', 1);

const allowedOrigins = [PUBLIC_URL, ...(process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)];
app.use(cors({
  origin: (origin, cb) => cb(null, !origin || allowedOrigins.includes(origin)),
  credentials: true,
}));
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/image_examples', requireUser, express.static(EXAMPLES_DIR));

/* ---------- oauth ---------- */

const authFail = (res, message) => res.redirect(`/?auth_error=${encodeURIComponent(message)}`);

function newOAuthState(res) {
  const state = crypto.randomBytes(16).toString('hex');
  setCookie(res, 'rdt_oauth', state, 600);
  return state;
}

function checkOAuthState(req, res) {
  const expected = parseCookies(req.headers.cookie).rdt_oauth;
  setCookie(res, 'rdt_oauth', '', 0);
  return Boolean(req.query.state && expected && req.query.state === expected);
}

app.get('/auth/google', (req, res) => {
  if (!process.env.GOOGLE_CLIENT_ID) return authFail(res, 'Google sign-in is not set up on this server');
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: `${PUBLIC_URL}/auth/google/callback`,
    response_type: 'code',
    scope: 'openid email profile',
    state: newOAuthState(res),
    prompt: 'select_account',
  });
  res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
});

app.get('/auth/google/callback', async (req, res) => {
  if (!checkOAuthState(req, res) || !req.query.code) return authFail(res, 'Google sign-in was cancelled');
  try {
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      body: new URLSearchParams({
        code: req.query.code,
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: `${PUBLIC_URL}/auth/google/callback`,
        grant_type: 'authorization_code',
      }),
    });
    const token = await tokenRes.json();
    if (!token.access_token) throw new Error(token.error_description || 'token exchange failed');

    const profileRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${token.access_token}` },
    });
    const profile = await profileRes.json();
    if (!profile.sub) throw new Error('no profile returned');

    const { user, created } = findOrCreateUser({
      provider: 'google',
      providerId: profile.sub,
      email: profile.email_verified ? profile.email : null,
      name: profile.name,
      avatar: profile.picture,
    });
    startSession(res, user);
    res.redirect(created ? '/?welcome=1' : '/');
  } catch (err) {
    console.error('[auth:google]', err.message);
    authFail(res, 'Google sign-in failed');
  }
});

app.get('/auth/github', (req, res) => {
  if (!process.env.GITHUB_CLIENT_ID) return authFail(res, 'GitHub sign-in is not set up on this server');
  const params = new URLSearchParams({
    client_id: process.env.GITHUB_CLIENT_ID,
    redirect_uri: `${PUBLIC_URL}/auth/github/callback`,
    scope: 'read:user user:email',
    state: newOAuthState(res),
  });
  res.redirect(`https://github.com/login/oauth/authorize?${params}`);
});

app.get('/auth/github/callback', async (req, res) => {
  if (!checkOAuthState(req, res) || !req.query.code) return authFail(res, 'GitHub sign-in was cancelled');
  try {
    const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_id: process.env.GITHUB_CLIENT_ID,
        client_secret: process.env.GITHUB_CLIENT_SECRET,
        code: req.query.code,
        redirect_uri: `${PUBLIC_URL}/auth/github/callback`,
      }),
    });
    const token = await tokenRes.json();
    if (!token.access_token) throw new Error(token.error_description || 'token exchange failed');

    const headers = {
      Authorization: `Bearer ${token.access_token}`,
      Accept: 'application/vnd.github+json',
      'User-Agent': 'rdt-ai',
    };
    const profile = await (await fetch('https://api.github.com/user', { headers })).json();
    if (!profile.id) throw new Error('no profile returned');

    let email = null;
    const emails = await (await fetch('https://api.github.com/user/emails', { headers })).json();
    if (Array.isArray(emails)) {
      const primary = emails.find((e) => e.primary && e.verified) || emails.find((e) => e.verified);
      email = primary ? primary.email : null;
    }

    const { user, created } = findOrCreateUser({
      provider: 'github',
      providerId: profile.id,
      email,
      name: profile.name || profile.login,
      avatar: profile.avatar_url,
    });
    startSession(res, user);
    res.redirect(created ? '/?welcome=1' : '/');
  } catch (err) {
    console.error('[auth:github]', err.message);
    authFail(res, 'GitHub sign-in failed');
  }
});

app.post('/api/auth/email', (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const mode = req.body.mode === 'signup' ? 'signup' : 'signin';

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: 'Enter a valid email address' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password needs at least 8 characters' });
  }

  const existing = db.byEmail(email);

  if (mode === 'signup') {
    if (existing) {
      return res.status(409).json({
        error: existing.password
          ? 'There is already an account with this email'
          : 'This email is linked to Google or GitHub. Sign in with that instead.',
      });
    }
    const { user } = findOrCreateUser({ provider: 'email', providerId: email, email });
    user.password = hashPassword(password);
    db.put(user);
    startSession(res, user);
    return res.json({ user: publicUser(user), created: true });
  }

  if (!existing || !existing.password || !checkPassword(password, existing.password)) {
    return res.status(401).json({ error: 'Wrong email or password' });
  }
  startSession(res, existing);
  res.json({ user: publicUser(existing), created: false });
});

app.post('/api/logout', (req, res) => {
  setCookie(res, 'rdt_session', '', 0);
  res.json({ ok: true });
});

app.get('/api/me', requireUser, (req, res) => res.json({ user: publicUser(req.user) }));

app.get('/api/config', (req, res) => {
  res.json({
    models: MODELS,
    recommended: RECOMMENDED,
    defaultModel: DEFAULT_MODEL,
    tokensPerMinute: CREDITS_PER_MINUTE,
    startingCredits: STARTING_CREDITS,
    providers: {
      google: Boolean(process.env.GOOGLE_CLIENT_ID),
      github: Boolean(process.env.GITHUB_CLIENT_ID),
    },
    shell: SHELL_ENABLED,
  });
});

/* ---------- context: instruction.md + image_examples ---------- */

function readInstructions() {
  try {
    return fs.readFileSync(INSTRUCTION_FILE, 'utf8');
  } catch {
    return '';
  }
}

function scanExamples() {
  let files;
  try {
    files = fs.readdirSync(EXAMPLES_DIR);
  } catch {
    return [];
  }
  return files
    .filter((f) => /\.(png|jpe?g|webp|gif)$/i.test(f))
    .sort()
    .map((file) => {
      const base = file.replace(/\.[^.]+$/, '');
      const noteFile = files.find((f) => f === `${base}.md` || f === `${base}.txt`);
      const full = path.join(EXAMPLES_DIR, file);
      return {
        file,
        full,
        size: fs.statSync(full).size,
        note: noteFile ? fs.readFileSync(path.join(EXAMPLES_DIR, noteFile), 'utf8').trim() : '',
      };
    });
}

function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

function buildSystemPrompt(instructions, examples, builtInCatalog = {}) {
  let out = instructions || 'You are a Roblox development assistant.';
  out += '\n\n---\n\n## Built-in library available in the website\n\n';
  const meshItems = Array.isArray(builtInCatalog.meshes) ? builtInCatalog.meshes : [];
  const scriptItems = Array.isArray(builtInCatalog.scripts) ? builtInCatalog.scripts : [];
  out += 'Before proposing a new starter, check this catalog for reusable built-in items. If a matching item exists, name it and explain how to adapt it; do not claim you opened or edited its source unless the user supplied the source content.\n';
  out += `Built_in_mesh: ${meshItems.map((x) => `${String(x.name || '').slice(0, 80)} (${String(x.file || '').slice(0, 100)})`).join(', ') || 'catalog unavailable'}\n`;
  out += `Built_in_scripts: ${scriptItems.map((x) => `${String(x.name || '').slice(0, 80)} (${String(x.file || '').slice(0, 100)})`).join(', ') || 'catalog unavailable'}\n`;
  out += '\n---\n\n## image_examples/ on this server\n\n';
  if (!examples.length) {
    out += 'The folder is empty right now.\n';
  } else {
    for (const ex of examples.slice(0, MAX_EXAMPLES)) {
      out += `- image_examples/${ex.file}${ex.note ? `\n  Note: ${ex.note.replace(/\n/g, '\n  ')}` : ''}\n`;
    }
    out += ATTACH_IMAGES
      ? '\nSome of these images are attached to the latest user message.\n'
      : '\nImages are not attached in this session. Work from file names and notes only.\n';
  }
  return out;
}

function attachImages(messages, examples) {
  const last = [...messages].reverse().find((m) => m.role === 'user');
  if (!last) return;
  const parts = [{ type: 'text', text: last.content }];
  for (const ex of examples.filter((e) => e.size < 1.5 * 1048576).slice(0, 4)) {
    const ext = path.extname(ex.file).slice(1).toLowerCase().replace('jpg', 'jpeg');
    const data = fs.readFileSync(ex.full).toString('base64');
    parts.push({ type: 'image_url', image_url: { url: `data:image/${ext};base64,${data}` } });
  }
  last.content = parts;
}

function sanitizeMessages(input) {
  if (!Array.isArray(input)) return [];
  return input
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-40)
    .map((m) => ({ role: m.role, content: m.content.slice(0, 32000) }));
}

/* ---------- generation ---------- */

const activeStreams = new Set();

function charge(user, ms, model) {
  const cost = round((ms / 60000) * CREDITS_PER_MINUTE);
  user.credits = Math.max(0, round(user.credits - cost));
  user.usage = [...(user.usage || []).slice(-199), { at: Date.now(), model, ms, cost }];
  db.put(user);
  return cost;
}

async function streamUpstream(model, messages, signal, send) {
  const res = await fetch(`${AI_BASE_URL}/chat/completions`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${AI_API_KEY}`,
    },
    body: JSON.stringify({ model, messages, stream: true }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Model provider returned ${res.status}: ${text.slice(0, 300)}`);
  }

  const decoder = new TextDecoder();
  let buffer = '';

  for await (const chunk of res.body) {
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop();

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const payload = trimmed.slice(5).trim();
      if (payload === '[DONE]') return;

      let json;
      try {
        json = JSON.parse(payload);
      } catch {
        continue;
      }
      const delta = json.choices?.[0]?.delta || {};
      // Provider reasoning fields are intentionally not forwarded to the browser.
      if (delta.content) send({ type: 'token', text: delta.content });
    }
  }
}

async function streamDemo(signal, send) {
  const wait = (ms) => new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      const err = new Error('aborted');
      err.name = 'AbortError';
      reject(err);
    }, { once: true });
  });

  for (const word of 'No provider configured, sending a placeholder reply.'.split(' ')) {
    send({ type: 'thinking', text: `${word} ` });
    await wait(40);
  }

  const reply = '<chat-title>Setup check</chat-title>'
    + 'There is no model provider connected yet, so this is a placeholder.\n\n'
    + 'Set `AI_BASE_URL` and `AI_API_KEY` in your environment (any OpenAI-compatible endpoint that serves the `free/*` models), then restart the server.';
  for (let i = 0; i < reply.length; i += 4) {
    send({ type: 'token', text: reply.slice(i, i + 4) });
    await wait(15);
  }
}

app.post('/api/chat', requireUser, async (req, res) => {
  const user = req.user;
  const model = MODELS.includes(req.body.model) ? req.body.model : DEFAULT_MODEL;
  const history = sanitizeMessages(req.body.messages);
  const rawCatalog = req.body.builtInCatalog && typeof req.body.builtInCatalog === 'object' ? req.body.builtInCatalog : {};
  const builtInCatalog = {
    meshes: Array.isArray(rawCatalog.meshes) ? rawCatalog.meshes.slice(0, 30).filter((x) => x && typeof x === 'object') : [],
    scripts: Array.isArray(rawCatalog.scripts) ? rawCatalog.scripts.slice(0, 30).filter((x) => x && typeof x === 'object') : [],
  };

  if (!history.length) return res.status(400).json({ error: 'Nothing to send' });
  if (user.credits <= 0) return res.status(402).json({ error: 'You are out of credits.' });
  if (activeStreams.has(user.id)) return res.status(429).json({ error: 'A reply is already being generated.' });

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const send = (data) => {
    if (!res.writableEnded) res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  const controller = new AbortController();
  let finished = false;
  res.on('close', () => {
    if (!finished) controller.abort();
  });
  activeStreams.add(user.id);

  const instructions = readInstructions();
  const builtInCount = builtInCatalog.meshes.length + builtInCatalog.scripts.length;
  send({ type: 'step', kind: 'folder', label: 'Checked Built_in_mesh and Built_in_scripts', detail: builtInCount ? `${builtInCatalog.meshes.length} meshes · ${builtInCatalog.scripts.length} scripts` : 'catalog unavailable' });
  send({
    type: 'step',
    kind: 'file',
    label: 'Read instruction.md',
    detail: instructions ? formatBytes(Buffer.byteLength(instructions)) : 'not found',
  });

  const examples = scanExamples();
  send({
    type: 'step',
    kind: 'folder',
    label: 'Listed image_examples/',
    detail: `${examples.length} image${examples.length === 1 ? '' : 's'}`,
  });
  for (const ex of examples.slice(0, MAX_EXAMPLES)) {
    send({
      type: 'step',
      kind: 'image',
      label: `image_examples/${ex.file}`,
      detail: ex.note ? 'has notes' : formatBytes(ex.size),
      src: `/image_examples/${encodeURIComponent(ex.file)}`,
    });
  }

  const messages = [{ role: 'system', content: buildSystemPrompt(instructions, examples, builtInCatalog) }, ...history];
  if (ATTACH_IMAGES && examples.length) attachImages(messages, examples);

  send({ type: 'step', kind: 'model', label: `Sent to ${model}`, detail: `${history.length} messages` });

  const started = Date.now();
  let reason = 'done';

  const meter = setInterval(() => {
    const spent = ((Date.now() - started) / 60000) * CREDITS_PER_MINUTE;
    if (spent >= user.credits) {
      reason = 'out_of_credits';
      controller.abort();
    }
  }, 1000);

  try {
    if (AI_BASE_URL) await streamUpstream(model, messages, controller.signal, send);
    else await streamDemo(controller.signal, send);
  } catch (err) {
    if (err.name !== 'AbortError') {
      reason = 'error';
      console.error('[chat]', err.message);
      send({ type: 'error', message: err.message });
    } else if (reason === 'done') {
      reason = 'stopped';
    }
  } finally {
    clearInterval(meter);
    activeStreams.delete(user.id);
    finished = true;

    const ms = Date.now() - started;
    const cost = charge(user, ms, model);

    if (reason === 'out_of_credits') {
      send({ type: 'error', code: 'out_of_tokens', message: 'Tokens ran out while generating.' });
    }
    send({ type: 'done', reason, seconds: round(ms / 1000, 1), cost, tokens: round(user.credits, 2) });
    res.end();
  }
});

/* ---------- approved actions ---------- */

function runShell(command) {
  return new Promise((resolve) => {
    if (!SHELL_ENABLED) {
      return resolve({ ok: false, status: 'disabled', output: 'Shell commands are turned off on this server (ENABLE_SHELL is not true).' });
    }

    const args = (command.match(/"[^"]*"|'[^']*'|\S+/g) || []).map((a) => a.replace(/^["']|["']$/g, ''));
    const bin = args.shift();

    if (!bin || !SHELL_ALLOW.includes(bin)) {
      return resolve({ ok: false, status: 'blocked', output: `"${bin || ''}" is not in SHELL_ALLOW (${SHELL_ALLOW.join(', ')}).` });
    }
    if (args.some((a) => a.includes('..') || path.isAbsolute(a))) {
      return resolve({ ok: false, status: 'blocked', output: 'Paths outside the workspace folder are not allowed.' });
    }

    fs.mkdirSync(WORKSPACE_DIR, { recursive: true });
    execFile(bin, args, {
      cwd: WORKSPACE_DIR,
      timeout: 20000,
      maxBuffer: 1024 * 1024,
      env: { PATH: process.env.PATH },
    }, (err, stdout, stderr) => {
      const output = `${stdout}${stderr ? `\n${stderr}` : ''}`.trim().slice(0, 8000);
      resolve({
        ok: !err,
        status: err ? 'failed' : 'ran',
        output: output || (err ? err.message : '(no output)'),
      });
    });
  });
}

function safeUrl(value) {
  try {
    const url = new URL(value.includes('://') ? value : `https://${value}`);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

app.post('/api/actions', requireUser, async (req, res) => {
  const { type, approved } = req.body;
  const payload = String(req.body.payload || '').slice(0, 2000);

  if (!['shell', 'mesh', 'chrome'].includes(type)) return res.status(400).json({ error: 'Unknown action' });

  req.user.actions = [...(req.user.actions || []).slice(-99), { at: Date.now(), type, payload, approved: Boolean(approved) }];
  db.put(req.user);

  if (!approved) return res.json({ ok: true, status: 'denied' });

  if (type === 'shell') return res.json(await runShell(payload));

  if (type === 'chrome') {
    const url = safeUrl(payload);
    return url
      ? res.json({ ok: true, status: 'approved', url })
      : res.json({ ok: false, status: 'blocked', output: 'Not a valid http(s) address.' });
  }

  res.json({ ok: true, status: 'approved' });
});

/* ---------- fallthrough ---------- */

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use((req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(PORT, () => {
  console.log(`RDT-AI on ${PUBLIC_URL}`);
  if (!AI_BASE_URL) console.log('AI_BASE_URL not set, replies will be placeholders.');
});
