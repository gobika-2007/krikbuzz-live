# Krikbuzz Live

Real-time mobile-first cricket match centre with WebSocket replay, over-by-over predictions, moderated fan chat, and SQL-grounded AI commentary/Q&A.

## Live Demo
- **Frontend (Vercel):** `<paste-your-vercel-url-here>`
- **Backend (Render):** `https://krikbuzz-live-omi1.onrender.com`

> **Note:** The backend is hosted on Render's free tier. If the app hasn't been opened recently, the initial wake-up may take ~30 seconds.

## Setup
1. **Backend:** `cd server && npm install && node index.js`
2. **Frontend:** `cd client && npm install && npm run dev`
3. Copy `.env.example` to `server/.env` and fill in `DATABASE_URL`, `JWT_SECRET`, and `GEMINI_API_KEY`.

## Test Logins
- **Fan:** `fan@krikbuzz.live` / `fan123`
- **Admin:** `admin@krikbuzz.live` / `admin123` *(can manually trigger ball simulation)*

> **Sign Up Password Rule:** New fan accounts require at least **8 characters** with at least one letter and one number.

## Feature Status
- **M1 Auth & Roles:** Done *(JWT + bcrypt, strong password validation, Fan/Admin RBAC)*
- **M2 Live Feed & Scorecard:** Done *(Auto-resets after 20 overs / 120 legal balls for realistic T20 display)*
- **M3 WebSocket Replay:** Done *(Buffer-and-drain replay with `since=<last_seq>`)*
- **M4 Predictions & Leaderboard:** Done *(Over-by-over run buckets & live scoring)*
- **M5 Fan Chat:** Done *(Rate limit: 5 msgs / 10s + AI moderation)*
- **M6 AI Commentary & Grounded Ask the Match:** Done *(Throttled commentary on boundaries/wickets + instant SQL fallback)*
- **M7 Responsive Mobile UI:** Done

## AI Usage Log
Used Gemini (`@google/genai`) for scaffolding architecture/docs, generating non-blocking commentary on key moments (4s, 6s, wickets), chat moderation, and SQL-grounded match Q&A with a verified PostgreSQL fallback when API quotas are busy.