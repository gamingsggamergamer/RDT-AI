const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');
require('dotenv').config();

const app = express();
app.use(express.json());
app.use(cors());
app.use(express.static('public'));

const BASE_URL = process.env.Base_URL || 'https://api.openai.com/v1'; // or your proxy endpoint
const API_KEY = process.env.Key;

// In-memory or database user store (replace with MongoDB/Supabase for production)
const users = new Map(); // key: email/uid, value: { credits, chats }

// Auth & Credit Initialization (75 credits on first sign-in)
app.post('/api/auth/signin', (req, res) => {
    const { provider, email, name } = req.body;
    const userId = email || `${provider}_user_${Date.now()}`;

    if (!users.has(userId)) {
        users.set(userId, {
            userId,
            name: name || 'Developer',
            provider,
            credits: 75.00,
            chats: []
        });
    }

    const userData = users.get(userId);
    res.json({ success: true, user: userData });
});

// Credit Deduction endpoint (0.35 credits per minute of response generation)
app.post('/api/credits/deduct', (req, res) => {
    const { userId, durationSeconds } = req.body;
    const user = users.get(userId);

    if (!user) return res.status(404).json({ error: 'User not found' });

    const minutes = durationSeconds / 60;
    const cost = parseFloat((minutes * 0.35).toFixed(4));

    if (user.credits < cost) {
        return res.status(400).json({ error: 'Insufficient credits', credits: user.credits });
    }

    user.credits = parseFloat((user.credits - cost).toFixed(2));
    res.json({ success: true, remainingCredits: user.credits, deducted: cost });
});

// AI Proxy endpoint with multi-model support
app.post('/api/chat', async (req, res) => {
    const { model, messages, userId } = req.body;

    try {
        const response = await fetch(`${BASE_URL}/chat/completions`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${API_KEY}`
            },
            body: JSON.stringify({ model, messages, stream: true })
        });

        if (!response.ok) {
            const err = await response.text();
            return res.status(response.status).json({ error: err });
        }

        // Pipe stream back to client
        res.setHeader('Content-Type', 'text/event-stream');
        response.body.pipe(res);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`RDT-AI server running on port ${PORT}`));
