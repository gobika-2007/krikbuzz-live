# Krikbuzz Live
Real-time mobile-first cricket match centre with WebSocket replay, over-by-over predictions, moderated fan chat, and grounded AI commentary/Q&A.

## Setup
1. Backend: \cd server && npm install && node index.js\
2. Frontend: \cd client && npm install && npm run dev\
3. Copy \.env.example\ to \server/.env\ and fill in \DATABASE_URL\, \JWT_SECRET\, \GEMINI_API_KEY\.

## Test Logins
- **Fan:** \an@krikbuzz.live\ / \an123\
- **Admin:** \dmin@krikbuzz.live\ / \dmin123\

## Feature Status
- M1 Auth & Roles: Done
- M2 Live Feed & Scorecard: Done
- M3 WebSocket Replay: Done
- M4 Predictions & Leaderboard: Done
- M5 Fan Chat (rate limit + AI moderation): Done
- M6 AI Commentary & Grounded Ask the Match: Done
- M7 Responsive Mobile UI: Done

## AI Usage Log
Used Gemini for scaffolding architecture/docs, generating non-blocking commentary, chat moderation, and SQL-grounded match Q&A.

> **Note:** The backend is hosted on Render's free tier. If the app hasn't been opened recently, the initial wake-up may take ~30 seconds.
