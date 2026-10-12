const express = require('express');
const path = require('path');
const { Readable } = require('stream');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.json({ limit: '50mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// Proxy endpoint to handle AI chat and bypass browser CORS/Fetch blocks
app.post('/api/chat', async (req, res) => {
    try {
        const response = await fetch("https://codex-relay.codes/v1/chat/completions", {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer sk-xTWLoQfCNDbY6FQaxqjjBq2eK5UiPaIoP7bbpQWFhAmNBNgh`
            },
            body: JSON.stringify(req.body)
        });

        if (!response.ok) {
            const errText = await response.text();
            return res.status(response.status).send(errText);
        }

        res.setHeader('Content-Type', response.headers.get('content-type') || 'text/event-stream');
        
        // Convert the Web Stream to a Node.js stream so it pipes correctly
        Readable.fromWeb(response.body).pipe(res);
    } catch (error) {
        console.error("Proxy error:", error);
        res.status(500).json({ error: error.message });
    }
});

app.listen(PORT, () => {
    console.log(`RDT-AI Server running on port ${PORT}`);
});
