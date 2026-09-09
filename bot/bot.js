{
  "name": "rdt-ai-app",
  "version": "1.0.0",
  "main": "server.js",
  "type": "module",
  "scripts": {
    "start": "concurrently \"node server.js\" \"node bot/bot.js\""
  },
  "dependencies": {
    "@google/genai": "latest",
    "concurrently": "^8.2.2",
    "discord.js": "^14.14.1",
    "dotenv": "^16.4.5",
    "express": "^4.19.2",
    "node-fetch": "^3.3.2"
  }
}
