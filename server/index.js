require('dotenv').config();
const http = require('http');
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { WebSocketServer } = require('ws');
const { GoogleGenAI } = require('@google/genai');
const { pool, initDB } = require('./db');

const app = express();
app.use(cors({ origin: process.env.FRONTEND_URL || '*', credentials: true }));
app.use(express.json());

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });
const ai = process.env.GEMINI_API_KEY ? new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }) : null;

const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret';
const rooms = new Map(); // matchId -> Set<ws>
const chatRateLimits = new Map(); // userId -> number[]

// --- Auth Helpers ---
function signToken(user) {
  return jwt.sign({ id: user.id, email: user.email, name: user.name, role: user.role }, JWT_SECRET, { expiresIn: '7d' });
}

function isStrongPassword(pw) {
  return typeof pw === 'string' && pw.length >= 8 && /[A-Za-z]/.test(pw) && /\d/.test(pw);
}

function requireAuth(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Missing token' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
  next();
}

// --- WebSocket Hub with Buffer-and-Drain Replay ---
function broadcast(matchId, payload) {
  const clients = rooms.get(matchId);
  if (!clients) return;
  const msg = JSON.stringify(payload);
  for (const ws of clients) {
    if (ws.readyState !== 1) continue;
    if (ws.isReplaying && payload.type === 'ball') {
      ws.liveBuffer.push(payload);
    } else {
      ws.send(msg);
    }
  }
}

wss.on('connection', async (ws, req) => {
  const url = new URL(req.url, 'http://localhost');
  const matchId = url.searchParams.get('matchId') || 'demo';
  const since = parseInt(url.searchParams.get('since') || '0', 10);

  ws.isReplaying = true;
  ws.liveBuffer = [];

  if (!rooms.has(matchId)) rooms.set(matchId, new Set());
  rooms.get(matchId).add(ws);

  ws.on('close', () => rooms.get(matchId)?.delete(ws));

  try {
    const { rows } = await pool.query(
      'SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC',
      [matchId, since]
    );
    let lastSent = since;
    for (const ball of rows) {
      ws.send(JSON.stringify({ type: 'ball', ...ball }));
      lastSent = ball.seq;
    }
    ws.isReplaying = false;
    for (const buffered of ws.liveBuffer) {
      if (buffered.seq > lastSent) {
        ws.send(JSON.stringify(buffered));
        lastSent = buffered.seq;
      }
    }
    ws.liveBuffer = [];
  } catch (err) {
    console.error('WS replay error:', err.message);
    ws.isReplaying = false;
  }
});

// --- Scorecard Helper ---
async function getScorecard(matchId) {
  const { rows } = await pool.query(
    `SELECT
       innings,
       COALESCE(SUM(runs_batter + extras), 0)::int AS runs,
       COUNT(*) FILTER (WHERE is_wicket)::int AS wickets,
       COUNT(*) FILTER (WHERE is_legal)::int AS legal_balls
     FROM balls WHERE match_id = $1 GROUP BY innings ORDER BY innings ASC`,
    [matchId]
  );
  return rows.map((r) => ({
    innings: r.innings,
    runs: r.runs,
    wickets: r.wickets,
    overs: `${Math.floor(r.legal_balls / 6)}.${r.legal_balls % 6}`,
    runRate: r.legal_balls > 0 ? Number((r.runs / (r.legal_balls / 6)).toFixed(2)) : 0
  }));
}

// --- Scoring Helper ---
const BUCKETS = ['0-5', '6-10', '11+'];
function getBucket(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

async function scoreOverIfComplete(matchId, innings, overNumber) {
  const { rows } = await pool.query(
    `SELECT COUNT(*) FILTER (WHERE is_legal)::int AS legal,
            COALESCE(SUM(runs_batter + extras), 0)::int AS runs
     FROM balls WHERE match_id = $1 AND innings = $2 AND over_number = $3`,
    [matchId, innings, overNumber]
  );
  if (rows[0].legal < 6) return;

  const actualIdx = BUCKETS.indexOf(getBucket(rows[0].runs));
  const { rows: preds } = await pool.query(
    'SELECT id, bucket FROM predictions WHERE match_id = $1 AND innings = $2 AND over_number = $3 AND points_awarded IS NULL',
    [matchId, innings, overNumber]
  );
  for (const p of preds) {
    const diff = Math.abs(BUCKETS.indexOf(p.bucket) - actualIdx);
    const pts = diff === 0 ? 10 : diff === 1 ? 3 : 0;
    await pool.query('UPDATE predictions SET points_awarded = $1 WHERE id = $2', [pts, p.id]);
  }
  broadcast(matchId, { type: 'leaderboard_update', innings, over_number: overNumber });
}

// --- Non-blocking AI Commentary ---
async function generateCommentary(ball) {
  if (!ai) return;
  try {
    const prompt = `Write one lively cricket commentary line (max 15 words) using ONLY this ball data: ${JSON.stringify(ball)}. Do not invent extra shots or past stats.`;
    const res = await ai.models.generateContent({ model: 'gemini-2.5-flash', contents: prompt });
    const text = (res.text || '').trim();
    if (!text) return;
    await pool.query('UPDATE balls SET commentary = $1 WHERE match_id = $2 AND seq = $3', [text, ball.match_id, ball.seq]);
    broadcast(ball.match_id, { type: 'commentary', seq: ball.seq, text });
  } catch (err) {
    console.error('AI commentary skipped:', err.message);
  }
}

// --- Ball Simulator ---
const BATTERS = ['V. Kohli', 'R. Sharma', 'S. Gill', 'S. Iyer'];
const BOWLERS = ['P. Cummins', 'M. Starc', 'J. Hazlewood'];
const OUTCOMES = [
  { runs: 0, extras: 0, isLegal: true, wicket: false },
  { runs: 1, extras: 0, isLegal: true, wicket: false },
  { runs: 2, extras: 0, isLegal: true, wicket: false },
  { runs: 4, extras: 0, isLegal: true, wicket: false },
  { runs: 6, extras: 0, isLegal: true, wicket: false },
  { runs: 0, extras: 1, isLegal: false, wicket: false },
  { runs: 0, extras: 0, isLegal: true, wicket: true }
];

async function simulateOneBall(matchId = 'demo') {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: mRows } = await client.query('SELECT * FROM matches WHERE id = $1 FOR UPDATE', [matchId]);
    if (!mRows.length) {
      await client.query('ROLLBACK');
      return null;
    }
    const seq = mRows[0].last_seq + 1;
    const { rows: countRows } = await client.query(
      'SELECT COUNT(*) FILTER (WHERE is_legal)::int AS legal FROM balls WHERE match_id = $1 AND innings = 1',
      [matchId]
    );
    const legalSoFar = countRows[0].legal;

    // Auto-reset match after 20 overs (120 legal balls) for realistic T20 display
    if (legalSoFar >= 120) {
      await client.query('DELETE FROM balls WHERE match_id = $1', [matchId]);
      await client.query('DELETE FROM predictions WHERE match_id = $1', [matchId]);
      await client.query('UPDATE matches SET last_seq = 0 WHERE id = $1', [matchId]);
      await client.query('COMMIT');
      broadcast(matchId, { type: 'match_reset' });
      return null;
    }

    const overNumber = Math.floor(legalSoFar / 6);
    const ballInOver = (legalSoFar % 6) + 1;
    const pick = OUTCOMES[Math.floor(Math.random() * OUTCOMES.length)];
    const batsman = BATTERS[seq % BATTERS.length];
    const bowler = BOWLERS[overNumber % BOWLERS.length];

    const { rows: bRows } = await client.query(
      `INSERT INTO balls (match_id, seq, innings, over_number, ball_in_over, is_legal, batsman, bowler, runs_batter, extras, is_wicket)
       VALUES ($1,$2,1,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [matchId, seq, overNumber, ballInOver, pick.isLegal, batsman, bowler, pick.runs, pick.extras, pick.wicket]
    );
    await client.query('UPDATE matches SET last_seq = $1 WHERE id = $2', [seq, matchId]);
    await client.query('COMMIT');

    const ball = bRows[0];
    broadcast(matchId, { type: 'ball', ...ball });
    scoreOverIfComplete(matchId, 1, overNumber).catch(console.error);
    if (ball.is_wicket || ball.runs_batter >= 4) {
      generateCommentary(ball).catch(() => {});
    }
    return ball;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

// --- Routes ---
app.get('/api/health', (_, res) => res.json({ status: 'ok' }));

app.post('/api/auth/signup', async (req, res) => {
  const email = (req.body.email || '').trim().toLowerCase();
  const name = (req.body.name || '').trim();
  const password = req.body.password || '';

  if (!email || !password || !name) {
    return res.status(400).json({ error: 'All fields required' });
  }
  if (!isStrongPassword(password)) {
    return res.status(400).json({ error: 'Password must be at least 8 characters and include a letter and a number' });
  }

  try {
    const hash = await bcrypt.hash(password, 10);
    const { rows } = await pool.query(
      `INSERT INTO users (email, password_hash, name, role) VALUES ($1,$2,$3,'fan')
       RETURNING id, email, name, role`,
      [email, hash, name]
    );
    res.status(201).json({ token: signToken(rows[0]), user: rows[0] });
  } catch {
    res.status(409).json({ error: 'Email already exists' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  const { rows } = await pool.query('SELECT * FROM users WHERE email = $1', [(email || '').toLowerCase()]);
  if (!rows.length || !(await bcrypt.compare(password || '', rows[0].password_hash))) {
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  const user = { id: rows[0].id, email: rows[0].email, name: rows[0].name, role: rows[0].role };
  res.json({ token: signToken(user), user });
});

app.get('/api/matches', async (_, res) => {
  const { rows } = await pool.query('SELECT * FROM matches ORDER BY id');
  const enriched = await Promise.all(rows.map(async (m) => ({ ...m, scorecard: await getScorecard(m.id) })));
  res.json({ matches: enriched });
});

app.get('/api/matches/:id/balls', async (req, res) => {
  const since = parseInt(req.query.since || '0', 10);
  const { rows } = await pool.query(
    'SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC',
    [req.params.id, since]
  );
  res.json({ balls: rows });
});

app.post('/api/matches/:id/predictions', requireAuth, async (req, res) => {
  const { innings = 1, over, bucket } = req.body;
  if (!BUCKETS.includes(bucket)) return res.status(400).json({ error: 'Invalid bucket' });
  const { rows: started } = await pool.query(
    'SELECT 1 FROM balls WHERE match_id = $1 AND innings = $2 AND over_number >= $3 LIMIT 1',
    [req.params.id, innings, over]
  );
  if (started.length) return res.status(409).json({ error: 'Over already started or finished' });

  try {
    const { rows } = await pool.query(
      `INSERT INTO predictions (match_id, user_id, innings, over_number, bucket)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [req.params.id, req.user.id, innings, over, bucket]
    );
    res.status(201).json({ prediction: rows[0] });
  } catch {
    res.status(409).json({ error: 'Already predicted for this over' });
  }
});

app.get('/api/matches/:id/leaderboard', async (req, res) => {
  const { rows } = await pool.query(
    `SELECT u.id, u.name, COALESCE(SUM(p.points_awarded), 0)::int AS points
     FROM predictions p JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1 GROUP BY u.id, u.name ORDER BY points DESC LIMIT 20`,
    [req.params.id]
  );
  res.json({ leaderboard: rows });
});

app.post('/api/matches/:id/chat', requireAuth, async (req, res) => {
  const text = (req.body.text || '').trim();
  if (!text) return res.status(400).json({ error: 'Empty message' });

  // Rate limit: 5 msgs per 10 seconds
  const now = Date.now();
  const times = (chatRateLimits.get(req.user.id) || []).filter((t) => now - t < 10000);
  if (times.length >= 5) return res.status(429).json({ error: 'Rate limit: max 5 messages per 10s' });
  times.push(now);
  chatRateLimits.set(req.user.id, times);

  // Moderation check
  if (ai) {
    try {
      const mod = await ai.models.generateContent({
        model: 'gemini-2.5-flash',
        contents: `Is this cricket fan chat message abusive, hateful, or spam? Reply strictly YES or NO.\nMessage: "${text}"`
      });
      if ((mod.text || '').trim().toUpperCase().startsWith('YES')) {
        return res.status(422).json({ error: 'Message blocked by moderation' });
      }
    } catch {}
  }

  const { rows } = await pool.query(
    'INSERT INTO chat_messages (match_id, user_id, text) VALUES ($1,$2,$3) RETURNING *',
    [req.params.id, req.user.id, text]
  );
  const msg = { type: 'chat', ...rows[0], user_name: req.user.name };
  broadcast(req.params.id, msg);
  res.status(201).json(msg);
});

app.post('/api/matches/:id/ask', async (req, res) => {
  const question = (req.body.question || '').trim();
  if (!question) return res.status(400).json({ error: 'Question required' });

  const scorecard = await getScorecard(req.params.id);
  const { rows: batters } = await pool.query(
    `SELECT batsman, SUM(runs_batter)::int AS runs, COUNT(*) FILTER (WHERE is_legal)::int AS balls
     FROM balls WHERE match_id = $1 GROUP BY batsman ORDER BY runs DESC`,
    [req.params.id]
  );
  const context = { scorecard, batters };
  const s = scorecard[0] || { runs: 0, wickets: 0, overs: '0.0', runRate: 0 };
  const fallback = `Score: ${s.runs}/${s.wickets} in ${s.overs} overs (RR: ${s.runRate}). Top scorer: ${batters[0]?.batsman || 'N/A'} (${batters[0]?.runs || 0} runs).`;

  if (!ai) return res.json({ answer: fallback });

  try {
    const resp = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: `Answer ONLY using this verified match JSON. Do not invent numbers. If not in JSON, say "I don't have that information in the current match data."\nData: ${JSON.stringify(context)}\nQuestion: ${question}`
    });
    res.json({ answer: (resp.text || '').trim() || fallback });
  } catch (err) {
    console.error('Ask AI fallback used:', err.message);
    res.json({ answer: `${fallback} (Verified SQL stats)` });
  }
});

app.post('/api/matches/:id/simulate', requireAuth, requireAdmin, async (req, res) => {
  const ball = await simulateOneBall(req.params.id);
  if (!ball) return res.status(404).json({ error: 'Match not found' });
  res.json({ ball });
});

const PORT = process.env.PORT || 4000;
initDB().then(() => {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Krikbuzz server running on http://localhost:${PORT}`);
    setInterval(() => simulateOneBall('demo').catch(console.error), 3000);
  });
});