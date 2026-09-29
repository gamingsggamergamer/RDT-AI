import express from 'express';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import fetch from 'node-fetch';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

const PUBLIC_DIR = path.join(__dirname, 'public');
const INDEX_FILE = path.join(PUBLIC_DIR, 'index.html');
const USERS_FILE = path.join(__dirname, 'users.json');

const GOOGLE_API_KEY = process.env.GOOGLE_API_KEY;
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;
const BOT_SECRET_KEY = process.env.BOT_SECRET_KEY;

const POINTS_PER_MINUTE = 10;

const googleAI = GOOGLE_API_KEY
    ? new GoogleGenAI({
        apiKey: GOOGLE_API_KEY
    })
    : null;

app.use(express.json({
    limit: '20mb'
}));

let usersDB = {};

function loadUsers() {
    try {
        if (!fs.existsSync(USERS_FILE)) {
            usersDB = {};
            return;
        }

        const raw = fs.readFileSync(
            USERS_FILE,
            'utf8'
        );

        usersDB = JSON.parse(raw || '{}');
    } catch (error) {
        console.error(
            'Failed to load users:',
            error
        );

        usersDB = {};
    }
}

function saveUsers() {
    try {
        fs.writeFileSync(
            USERS_FILE,
            JSON.stringify(usersDB, null, 2),
            'utf8'
        );
    } catch (error) {
        console.error(
            'Failed to save users:',
            error
        );
    }
}

function generateUserId() {
    return crypto.randomUUID();
}

function generateApiKey() {
    return (
        'rdt_' +
        crypto.randomBytes(32).toString('hex')
    );
}

function roundNumber(
    value,
    decimals = 2
) {
    const multiplier =
        10 ** decimals;

    return Math.round(
        (value + Number.EPSILON) *
        multiplier
    ) / multiplier;
}

function normalizeEffort(effort) {
    const allowed = [
        'minimal',
        'low',
        'medium',
        'high'
    ];

    return allowed.includes(effort)
        ? effort
        : 'medium';
}

function getModelName(model) {
    if (
        model ===
        'stealth/space-bunny-alpha'
    ) {
        return 'Space Bunny';
    }

    return 'Gemini';
}

function getSystemPrompt() {
    return `
You are RDT-AI, an AI assistant focused on Roblox development.

You specialize in:
- Roblox Luau
- Roblox Studio
- Gameplay systems
- UI systems
- Procedural modeling
- Animation
- Rigging
- Multiplayer systems
- Debugging
- Performance
- Client/server architecture

When providing Roblox implementation code:
- Use Roblox Luau.
- Do not invent Roblox APIs.
- Do not invent asset IDs.
- Prefer complete replacement scripts when fixing a script.
- Clearly explain where scripts belong.
- Respect server/client boundaries.
- Keep server gameplay authority on the server.
- Make code maintainable and readable.
- Do not claim something was tested unless it actually was.
- Do not place comments inside Roblox scripts unless the user asks for comments.

For Roblox Studio requests, include exactly 5 useful feature recommendations at the end of a substantial code response.

If the user asks something unrelated to Roblox, answer normally.
`;
}

function extractGeminiText(response) {
    if (!response) {
        return '';
    }

    if (
        typeof response.text ===
        'string'
    ) {
        return response.text;
    }

    if (
        typeof response.text ===
        'function'
    ) {
        try {
            return response.text();
        } catch {
        }
    }

    if (response.candidates?.length) {
        const parts =
            response.candidates[0]
                ?.content
                ?.parts || [];

        return parts
            .map(
                part =>
                    part?.text || ''
            )
            .join('');
    }

    return '';
}

async function askGemini({
    message,
    history,
    effort
}) {
    if (!googleAI) {
        throw new Error(
            'GOOGLE_API_KEY is not configured.'
        );
    }

    const validEffort =
        normalizeEffort(effort);

    const contents = [];

    if (Array.isArray(history)) {
        for (
            const item of history
        ) {
            if (
                !item ||
                !item.role ||
                typeof item.text !==
                    'string'
            ) {
                continue;
            }

            contents.push({
                role:
                    item.role ===
                    'assistant'
                        ? 'model'
                        : 'user',

                parts: [
                    {
                        text: item.text
                    }
                ]
            });
        }
    }

    contents.push({
        role: 'user',

        parts: [
            {
                text: message
            }
        ]
    });

    const response =
        await googleAI.models.generateContent({
            model:
                'gemini-3.6-flash',

            contents,

            config: {
                systemInstruction:
                    getSystemPrompt(),

                thinkingConfig: {
                    thinkingLevel:
                        validEffort
                }
            }
        });

    const text =
        extractGeminiText(response);

    if (!text.trim()) {
        throw new Error(
            'Gemini returned an empty response.'
        );
    }

    return text;
}

async function askSpaceBunny({
    message,
    history
}) {
    if (!OPENROUTER_API_KEY) {
        throw new Error(
            'OPENROUTER_API_KEY is not configured.'
        );
    }

    const messages = [
        {
            role: 'system',
            content:
                getSystemPrompt()
        }
    ];

    if (Array.isArray(history)) {
        for (
            const item of history
        ) {
            if (
                !item ||
                !item.role ||
                typeof item.text !==
                    'string'
            ) {
                continue;
            }

            messages.push({
                role:
                    item.role ===
                    'assistant'
                        ? 'assistant'
                        : 'user',

                content: item.text
            });
        }
    }

    messages.push({
        role: 'user',
        content: message
    });

    const response =
        await fetch(
            'https://openrouter.ai/api/v1/chat/completions',
            {
                method: 'POST',

                headers: {
                    'Authorization':
                        `Bearer ${OPENROUTER_API_KEY}`,

                    'Content-Type':
                        'application/json',

                    'HTTP-Referer':
                        'https://rdt-ai.com',

                    'X-Title':
                        'RDT-AI'
                },

                body: JSON.stringify({
                    model:
                        'stealth/space-bunny-alpha',

                    messages
                })
            }
        );

    let data;

    try {
        data =
            await response.json();
    } catch {
        throw new Error(
            `Space Bunny returned HTTP ${response.status}.`
        );
    }

    if (!response.ok) {
        const providerMessage =
            data?.error?.message ||
            data?.error ||
            `HTTP ${response.status}`;

        throw new Error(
            `Space Bunny error: ${providerMessage}`
        );
    }

    const text =
        data
            ?.choices
            ?.[0]
            ?.message
            ?.content || '';

    if (!text.trim()) {
        throw new Error(
            'Space Bunny returned an empty response.'
        );
    }

    return text;
}

function calculateCharge(
    elapsedSeconds
) {
    const charge =
        (
            elapsedSeconds /
            60
        ) *
        POINTS_PER_MINUTE;

    return roundNumber(
        charge,
        2
    );
}

loadUsers();

/*
    Website
*/

app.get('/', (req, res) => {
    if (!fs.existsSync(INDEX_FILE)) {
        return res
            .status(500)
            .send(
                'RDT-AI error: Public/index.html was not found.'
            );
    }

    res.sendFile(
        INDEX_FILE
    );
});

app.use(
    express.static(
        PUBLIC_DIR
    )
);

/*
    User initialization
*/

app.post(
    '/api/user/init',
    (req, res) => {
        try {
            const userId =
                generateUserId();

            usersDB[userId] = {
                userId,
                apiKey: null,
                authenticated:
                    false,

                points: 0,

                totalUsage: 0,

                totalUsageSeconds:
                    0,

                createdAt:
                    Date.now()
            };

            saveUsers();

            res.json({
                success: true,
                userId,

                points: 0,

                totalUsage: 0,

                totalUsageSeconds:
                    0
            });
        } catch (error) {
            console.error(error);

            res.status(500).json({
                success: false,

                error:
                    'Failed to initialize user.'
            });
        }
    }
);

/*
    API key verification
*/

app.post(
    '/api/user/verify-key',
    (req, res) => {
        try {
            const {
                userId,
                apiKey
            } = req.body || {};

            if (
                !userId ||
                !apiKey
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,

                        error:
                            'User ID and API key are required.'
                    });
            }

            const user =
                usersDB[userId];

            if (!user) {
                return res
                    .status(404)
                    .json({
                        success: false,

                        error:
                            'User was not found.'
                    });
            }

            const matchingUserId =
                Object.keys(
                    usersDB
                ).find(
                    id =>
                        usersDB[id]
                            ?.apiKey ===
                        apiKey
                );

            if (
                !matchingUserId
            ) {
                return res
                    .status(401)
                    .json({
                        success: false,

                        error:
                            'Invalid API key.'
                    });
            }

            const storedUser =
                usersDB[
                    matchingUserId
                ];

            if (
                matchingUserId !==
                userId
            ) {
                delete usersDB[userId];

                storedUser.userId =
                    matchingUserId;

                saveUsers();

                return res.json({
                    success: true,

                    userId:
                        matchingUserId,

                    points:
                        Number(
                            storedUser.points ||
                            0
                        ),

                    totalUsage:
                        Number(
                            storedUser.totalUsage ||
                            0
                        ),

                    totalUsageSeconds:
                        Number(
                            storedUser
                                .totalUsageSeconds ||
                            0
                        ),

                    authenticated:
                        true
                });
            }

            storedUser.authenticated =
                true;

            saveUsers();

            return res.json({
                success: true,

                userId,

                points:
                    Number(
                        storedUser.points ||
                        0
                    ),

                totalUsage:
                    Number(
                        storedUser.totalUsage ||
                        0
                    ),

                totalUsageSeconds:
                    Number(
                        storedUser
                            .totalUsageSeconds ||
                        0
                    ),

                authenticated:
                    true
            });
        } catch (error) {
            console.error(error);

            res.status(500).json({
                success: false,

                error:
                    'Failed to verify API key.'
            });
        }
    }
);

/*
    Link API key
*/

app.post(
    '/api/user/link-key',
    (req, res) => {
        try {
            const {
                userId,
                apiKey
            } = req.body || {};

            if (
                !userId ||
                !apiKey
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,

                        error:
                            'User ID and API key are required.'
                    });
            }

            if (
                !usersDB[userId]
            ) {
                usersDB[userId] = {
                    userId,

                    apiKey,

                    authenticated:
                        true,

                    points: 0,

                    totalUsage: 0,

                    totalUsageSeconds:
                        0,

                    createdAt:
                        Date.now()
                };
            } else {
                usersDB[userId]
                    .apiKey =
                    apiKey;

                usersDB[userId]
                    .authenticated =
                    true;
            }

            saveUsers();

            res.json({
                success: true,

                points:
                    Number(
                        usersDB[userId]
                            .points ||
                        0
                    ),

                totalUsage:
                    Number(
                        usersDB[userId]
                            .totalUsage ||
                        0
                    ),

                totalUsageSeconds:
                    Number(
                        usersDB[userId]
                            .totalUsageSeconds ||
                        0
                    )
            });
        } catch (error) {
            console.error(error);

            res.status(500).json({
                success: false,

                error:
                    'Failed to link API key.'
            });
        }
    }
);

/*
    Discord bot API
*/

app.post(
    '/api/bot/create-key',
    (req, res) => {
        try {
            const {
                secret,
                discordUserId,
                points
            } = req.body || {};

            if (
                !BOT_SECRET_KEY ||
                secret !==
                    BOT_SECRET_KEY
            ) {
                return res
                    .status(401)
                    .json({
                        success: false,

                        error:
                            'Unauthorized.'
                    });
            }

            if (!discordUserId) {
                return res
                    .status(400)
                    .json({
                        success: false,

                        error:
                            'Discord user ID is required.'
                    });
            }

            const existingUserId =
                Object.keys(
                    usersDB
                ).find(
                    id =>
                        usersDB[id]
                            ?.discordUserId ===
                        discordUserId
                );

            if (
                existingUserId
            ) {
                const existingUser =
                    usersDB[
                        existingUserId
                    ];

                return res.json({
                    success: true,

                    userId:
                        existingUserId,

                    apiKey:
                        existingUser.apiKey,

                    points:
                        Number(
                            existingUser.points ||
                            0
                        )
                });
            }

            const userId =
                generateUserId();

            const apiKey =
                generateApiKey();

            usersDB[userId] = {
                userId,

                discordUserId,

                apiKey,

                authenticated:
                    true,

                points:
                    Number(
                        points || 0
                    ),

                totalUsage: 0,

                totalUsageSeconds:
                    0,

                createdAt:
                    Date.now()
            };

            saveUsers();

            res.json({
                success: true,

                userId,

                apiKey,

                points:
                    Number(
                        points || 0
                    )
            });
        } catch (error) {
            console.error(error);

            res.status(500).json({
                success: false,

                error:
                    'Failed to create API key.'
            });
        }
    }
);

/*
    Chat
*/

app.post(
    '/api/chat',
    async (req, res) => {
        const serverStartedAt =
            process.hrtime.bigint();

        try {
            const {
                userId,
                message,
                history,
                model,
                effort,
                search
            } = req.body || {};

            if (!userId) {
                return res
                    .status(401)
                    .json({
                        success: false,

                        error:
                            'User ID is required.'
                    });
            }

            const user =
                usersDB[userId];

            if (!user) {
                return res
                    .status(401)
                    .json({
                        success: false,

                        error:
                            'User session was not found.'
                    });
            }

            if (
                !user.authenticated
            ) {
                return res
                    .status(401)
                    .json({
                        success: false,

                        error:
                            'Authentication required.'
                    });
            }

            if (
                !message ||
                typeof message !==
                    'string'
            ) {
                return res
                    .status(400)
                    .json({
                        success: false,

                        error:
                            'Message is required.'
                    });
            }

            const currentPoints =
                Number(
                    user.points || 0
                );

            if (
                currentPoints <=
                0
            ) {
                return res
                    .status(402)
                    .json({
                        success: false,

                        error:
                            'You do not have enough points.',

                        remainingPoints:
                            currentPoints
                    });
            }

            const selectedModel =
                model ===
                'stealth/space-bunny-alpha'
                    ? 'stealth/space-bunny-alpha'
                    : 'gemini-3.6-flash';

            const selectedModelName =
                getModelName(
                    selectedModel
                );

            const selectedEffort =
                normalizeEffort(
                    effort
                );

            let reply;

            if (
                selectedModel ===
                'stealth/space-bunny-alpha'
            ) {
                reply =
                    await askSpaceBunny({
                        message,
                        history
                    });
            } else {
                reply =
                    await askGemini({
                        message,
                        history,
                        effort:
                            selectedEffort
                    });
            }

            const elapsedNanoseconds =
                process.hrtime.bigint() -
                serverStartedAt;

            const elapsedSeconds =
                Number(
                    elapsedNanoseconds
                ) /
                1_000_000_000;

            const roundedElapsed =
                roundNumber(
                    elapsedSeconds,
                    2
                );

            const pointsCharged =
                calculateCharge(
                    elapsedSeconds
                );

            user.points =
                roundNumber(
                    Math.max(
                        0,

                        Number(
                            user.points ||
                            0
                        ) -
                        pointsCharged
                    ),

                    2
                );

            user.totalUsage =
                Number(
                    user.totalUsage ||
                    0
                ) + 1;

            user.totalUsageSeconds =
                Number(
                    user.totalUsageSeconds ||
                    0
                ) +
                elapsedSeconds;

            saveUsers();

            res.json({
                success: true,

                reply,

                model:
                    selectedModel,

                modelName:
                    selectedModelName,

                effort:
                    selectedEffort,

                search:
                    Boolean(search),

                elapsedSeconds:
                    roundedElapsed,

                pointsCharged,

                remainingPoints:
                    roundNumber(
                        user.points,
                        2
                    ),

                totalUsage:
                    user.totalUsage,

                totalUsageSeconds:
                    roundNumber(
                        user.totalUsageSeconds,
                        2
                    )
            });
        } catch (error) {
            const elapsedNanoseconds =
                process.hrtime.bigint() -
                serverStartedAt;

            const elapsedSeconds =
                Number(
                    elapsedNanoseconds
                ) /
                1_000_000_000;

            console.error(
                'Chat error:',
                error
            );

            res.status(500).json({
                success: false,

                error:
                    error?.message ||
                    'Failed to generate response.',

                elapsedSeconds:
                    roundNumber(
                        elapsedSeconds,
                        2
                    )
            });
        }
    }
);

/*
    User statistics
*/

app.get(
    '/api/user/stats/:userId',
    (req, res) => {
        try {
            const user =
                usersDB[
                    req.params.userId
                ];

            if (!user) {
                return res
                    .status(404)
                    .json({
                        success: false,

                        error:
                            'User was not found.'
                    });
            }

            res.json({
                success: true,

                points:
                    Number(
                        user.points ||
                        0
                    ),

                totalUsage:
                    Number(
                        user.totalUsage ||
                        0
                    ),

                totalUsageSeconds:
                    roundNumber(
                        Number(
                            user
                                .totalUsageSeconds ||
                            0
                        ),
                        2
                    )
            });
        } catch (error) {
            console.error(error);

            res.status(500).json({
                success: false,

                error:
                    'Failed to load user statistics.'
            });
        }
    }
);

/*
    Unknown routes
*/

app.use(
    (req, res) => {
        res.status(404).send(
            'RDT-AI: Not Found'
        );
    }
);

app.listen(
    PORT,
    '0.0.0.0',
    () => {
        console.log(
            `RDT-AI running on port ${PORT}`
        );

        console.log(
            `Public directory: ${PUBLIC_DIR}`
        );

        console.log(
            `Index file: ${INDEX_FILE}`
        );

        console.log(
            `Index exists: ${fs.existsSync(INDEX_FILE)}`
        );
    }
);
