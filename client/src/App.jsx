import { useEffect, useMemo, useRef, useState } from 'react';

const API = import.meta.env.VITE_API_URL || 'http://localhost:4000';
const WS_URL = import.meta.env.VITE_WS_URL || 'ws://localhost:4000/ws';

export default function App() {
  const [token, setToken] = useState(localStorage.getItem('kb_token') || '');
  const [user, setUser] = useState(() => JSON.parse(localStorage.getItem('kb_user') || 'null'));
  const [showAuth, setShowAuth] = useState(false);
  const [authMode, setAuthMode] = useState('login');
  const [form, setForm] = useState({ email: '', password: '', name: '' });
  const [authError, setAuthError] = useState('');

  const [rightTab, setRightTab] = useState('predict'); // 'predict' | 'chat' | 'ask'
  const [balls, setBalls] = useState([]);
  const [score, setScore] = useState({ runs: 0, wickets: 0, overs: '0.0', runRate: '0.00' });
  const [wsStatus, setWsStatus] = useState('Connecting');
  const lastSeqRef = useRef(0);

  const [bucket, setBucket] = useState('6-10');
  const [predMsg, setPredMsg] = useState('');
  const [leaderboard, setLeaderboard] = useState([]);

  const [chatText, setChatText] = useState('');
  const [chatMessages, setChatMessages] = useState([]);
  const [chatError, setChatError] = useState('');

  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [asking, setAsking] = useState(false);

  const recalcScore = (list) => {
    const runs = list.reduce((s, b) => s + Number(b.runs_batter || 0) + Number(b.extras || 0), 0);
    const wickets = list.filter((b) => b.is_wicket).length;
    const legal = list.filter((b) => b.is_legal).length;
    setScore({
      runs,
      wickets,
      overs: `${Math.floor(legal / 6)}.${legal % 6}`,
      runRate: legal > 0 ? (runs / (legal / 6)).toFixed(2) : '0.00'
    });
  };

  const fetchLeaderboard = async () => {
    try {
      const res = await fetch(`${API}/api/matches/demo/leaderboard`);
      const data = await res.json();
      setLeaderboard(data.leaderboard || []);
    } catch {}
  };

  useEffect(() => {
    let ws;
    let timer;
    let stopped = false;

    const connect = () => {
      if (stopped) return;
      setWsStatus('Connecting');
      ws = new WebSocket(`${WS_URL}?matchId=demo&since=${lastSeqRef.current}`);

      ws.onopen = () => setWsStatus('LIVE');
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.type === 'ball') {
          setBalls((prev) => {
            if (prev.some((b) => b.seq === msg.seq)) return prev;
            const next = [...prev, msg].sort((a, b) => a.seq - b.seq);
            lastSeqRef.current = Math.max(lastSeqRef.current, msg.seq);
            recalcScore(next);
            return next;
          });
        } else if (msg.type === 'commentary') {
          setBalls((prev) => prev.map((b) => (b.seq === msg.seq ? { ...b, commentary: msg.text } : b)));
        } else if (msg.type === 'chat') {
          setChatMessages((prev) => [...prev.slice(-49), msg]);
        } else if (msg.type === 'leaderboard_update') {
          fetchLeaderboard();
        }
      };
      ws.onclose = () => {
        setWsStatus('Reconnecting');
        if (!stopped) timer = setTimeout(connect, 2000);
      };
    };

    connect();
    fetchLeaderboard();
    return () => {
      stopped = true;
      clearTimeout(timer);
      ws?.close();
    };
  }, []);

  // Derived analytics for KPI strip & momentum chart
  const stats = useMemo(() => {
    const fours = balls.filter((b) => b.runs_batter === 4).length;
    const sixes = balls.filter((b) => b.runs_batter === 6).length;
    const batterMap = {};
    const overMap = {};

    for (const b of balls) {
      batterMap[b.batsman] = (batterMap[b.batsman] || 0) + Number(b.runs_batter || 0);
      if (!overMap[b.over_number]) overMap[b.over_number] = { over: b.over_number + 1, runs: 0, wickets: 0 };
      overMap[b.over_number].runs += Number(b.runs_batter || 0) + Number(b.extras || 0);
      if (b.is_wicket) overMap[b.over_number].wickets += 1;
    }

    const topBatter = Object.entries(batterMap).sort((a, b) => b[1] - a[1])[0] || ['—', 0];
    const overData = Object.values(overMap).slice(-12);
    const maxOverRuns = Math.max(10, ...overData.map((o) => o.runs));
    return { fours, sixes, topBatter, overData, maxOverRuns };
  }, [balls]);

  const handleAuth = async (e) => {
    e.preventDefault();
    setAuthError('');
    const endpoint = authMode === 'login' ? '/api/auth/login' : '/api/auth/signup';
    const res = await fetch(`${API}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(form)
    });
    const data = await res.json();
    if (!res.ok) return setAuthError(data.error || 'Auth failed');
    setToken(data.token);
    setUser(data.user);
    localStorage.setItem('kb_token', data.token);
    localStorage.setItem('kb_user', JSON.stringify(data.user));
    setShowAuth(false);
    setForm({ email: '', password: '', name: '' });
  };

  const logout = () => {
    setToken('');
    setUser(null);
    localStorage.removeItem('kb_token');
    localStorage.removeItem('kb_user');
  };

  const currentOver = Math.floor(balls.filter((b) => b.is_legal).length / 6);
  const nextOver = currentOver + 1;
  const recentBalls = balls.slice(-8);
  const lastBall = balls[balls.length - 1];

  const submitPrediction = async () => {
    setPredMsg('');
    if (!token) return setShowAuth(true);
    const res = await fetch(`${API}/api/matches/demo/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ innings: 1, over: nextOver, bucket })
    });
    const data = await res.json();
    setPredMsg(res.ok ? `Locked "${bucket}" for Over ${nextOver + 1}!` : data.error);
  };

  const sendChat = async (e) => {
    e.preventDefault();
    setChatError('');
    if (!token) return setShowAuth(true);
    if (!chatText.trim()) return;
    const res = await fetch(`${API}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ text: chatText })
    });
    const data = await res.json();
    if (!res.ok) return setChatError(data.error || 'Blocked');
    setChatText('');
  };

  const askMatch = async (e) => {
    e.preventDefault();
    if (!question.trim()) return;
    setAsking(true);
    setAnswer('');
    try {
      const res = await fetch(`${API}/api/matches/demo/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question })
      });
      const data = await res.json();
      setAnswer(data.answer || 'No answer.');
    } finally {
      setAsking(false);
    }
  };

  const ballBadgeColor = (b) => {
    if (b.is_wicket) return '#ef4444';
    if (b.runs_batter === 6) return '#8b5cf6';
    if (b.runs_batter === 4) return '#10b981';
    if (!b.is_legal) return '#f59e0b';
    return '#334155';
  };

  const ballLabel = (b) => (b.is_wicket ? 'W' : !b.is_legal ? `${b.extras}ex` : `${b.runs_batter}`);

  return (
    <div style={{ minHeight: '100vh', background: 'radial-gradient(circle at top left, #0f2922 0%, #090e1a 45%, #070b14 100%)', color: '#f1f5f9', fontFamily: 'system-ui, -apple-system, sans-serif' }}>
      <style>{`
        .kb-grid { display: grid; grid-template-columns: 1.45fr 1fr; gap: 18px; align-items: start; }
        .kb-kpis { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; }
        @media (max-width: 960px) {
          .kb-grid { grid-template-columns: 1fr; }
          .kb-kpis { grid-template-columns: repeat(2, 1fr); }
        }
        .kb-card { background: rgba(19, 28, 46, 0.85); backdrop-filter: blur(10px); border: 1px solid #26354f; border-radius: 16px; padding: 16px; }
        .kb-btn { background: linear-gradient(135deg, #10b981, #059669); color: #022c22; border: none; border-radius: 10px; padding: 10px 14px; font-weight: 800; cursor: pointer; }
        .kb-input { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 10px; border: 1px solid #334155; background: #090e1a; color: #fff; outline: none; }
      `}</style>

      {/* Full-Width Top Navbar */}
      <header style={{ borderBottom: '1px solid #1e293b', background: 'rgba(9,14,26,0.8)', backdropFilter: 'blur(8px)', position: 'sticky', top: 0, zIndex: 20 }}>
        <div style={{ maxWidth: 1320, margin: '0 auto', padding: '12px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <span style={{ fontSize: 24 }}>🏏</span>
            <div>
              <div style={{ fontWeight: 900, fontSize: 18, letterSpacing: -0.4 }}>Krikbuzz Live</div>
              <div style={{ fontSize: 11, color: '#94a3b8' }}>Real-Time AI Match Centre · IND vs AUS</div>
            </div>
            <span style={{ marginLeft: 8, fontSize: 11, fontWeight: 800, padding: '4px 10px', borderRadius: 99, background: wsStatus === 'LIVE' ? '#064e3b' : '#78350f', color: wsStatus === 'LIVE' ? '#34d399' : '#fde68a', border: '1px solid #10b98155' }}>
              ● {wsStatus} · #{lastSeqRef.current}
            </span>
          </div>

          {user ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span style={{ fontSize: 13, color: '#cbd5e1' }}><b>{user.name}</b> ({user.role})</span>
              <button onClick={logout} style={{ background: '#1e293b', color: '#e2e8f0', border: '1px solid #334155', borderRadius: 8, padding: '7px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                Logout
              </button>
            </div>
          ) : (
            <button onClick={() => setShowAuth(true)} className="kb-btn" style={{ padding: '8px 16px', fontSize: 13 }}>
              Login / Sign Up
            </button>
          )}
        </div>
      </header>

      {/* Full-Width Dashboard Container */}
      <main style={{ maxWidth: 1320, margin: '0 auto', padding: '18px 20px 40px' }}>
        <div className="kb-grid">
          {/* LEFT COLUMN: Scoreboard + KPIs + Momentum Chart + Commentary */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            {/* Hero Scoreboard */}
            <div style={{ background: 'linear-gradient(135deg, #065f46 0%, #0f172a 65%, #1e1b4b 100%)', borderRadius: 20, padding: 24, border: '1px solid #10b98155', boxShadow: '0 10px 30px rgba(0,0,0,0.35)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10 }}>
                <div>
                  <div style={{ fontSize: 12, color: '#a7f3d0', fontWeight: 700, letterSpacing: 0.6 }}>DEMO MATCH · LIVE FEED</div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, marginTop: 4 }}>
                    <span style={{ fontSize: 52, fontWeight: 900, letterSpacing: -1.5, lineHeight: 1 }}>
                      {score.runs}/{score.wickets}
                    </span>
                    <span style={{ fontSize: 20, color: '#cbd5e1', fontWeight: 600 }}>({score.overs} ov)</span>
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 12, color: '#a7f3d0' }}>Current Run Rate</div>
                  <div style={{ fontSize: 30, fontWeight: 800, color: '#34d399' }}>{score.runRate}</div>
                  {lastBall && <div style={{ fontSize: 12, color: '#cbd5e1' }}>Striker: <b>{lastBall.batsman}</b> · Bowler: {lastBall.bowler}</div>}
                </div>
              </div>

              <div style={{ display: 'flex', gap: 8, marginTop: 18, alignItems: 'center', flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, color: '#94a3b8', marginRight: 4 }}>Recent Balls:</span>
                {recentBalls.map((b) => (
                  <span key={b.seq} style={{ width: 32, height: 32, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 800, background: ballBadgeColor(b), color: '#fff' }}>
                    {ballLabel(b)}
                  </span>
                ))}
              </div>
            </div>

            {/* KPI Strip */}
            <div className="kb-kpis">
              <div className="kb-card">
                <div style={{ fontSize: 11, color: '#94a3b8' }}>TOP SCORER</div>
                <div style={{ fontSize: 16, fontWeight: 800, marginTop: 4 }}>{stats.topBatter[0]}</div>
                <div style={{ fontSize: 12, color: '#34d399' }}>{stats.topBatter[1]} runs</div>
              </div>
              <div className="kb-card">
                <div style={{ fontSize: 11, color: '#94a3b8' }}>BOUNDARIES</div>
                <div style={{ fontSize: 18, fontWeight: 800, marginTop: 4 }}>{stats.fours} × 4s</div>
                <div style={{ fontSize: 12, color: '#a78bfa' }}>{stats.sixes} × 6s</div>
              </div>
              <div className="kb-card">
                <div style={{ fontSize: 11, color: '#94a3b8' }}>BALLS SYNCED</div>
                <div style={{ fontSize: 20, fontWeight: 800, marginTop: 4 }}>{balls.length}</div>
                <div style={{ fontSize: 12, color: '#38bdf8' }}>Auto-replay ON</div>
              </div>
              <div className="kb-card">
                <div style={{ fontSize: 11, color: '#94a3b8' }}>NEXT OVER</div>
                <div style={{ fontSize: 20, fontWeight: 800, marginTop: 4 }}>Over {nextOver + 1}</div>
                <div style={{ fontSize: 12, color: '#fbbf24' }}>Predictions open</div>
              </div>
            </div>

            {/* Runs-per-Over Momentum Chart */}
            <div className="kb-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 12 }}>
                <h4 style={{ margin: 0, fontSize: 14 }}>📊 Over-by-Over Momentum</h4>
                <span style={{ fontSize: 11, color: '#64748b' }}>Last {stats.overData.length} overs</span>
              </div>
              <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10, height: 110, paddingTop: 10 }}>
                {stats.overData.map((o) => (
                  <div key={o.over} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                    <span style={{ fontSize: 11, color: '#cbd5e1', fontWeight: 700 }}>{o.runs}</span>
                    <div style={{
                      width: '100%', maxWidth: 36, borderRadius: '6px 6px 2px 2px',
                      height: `${Math.max(10, (o.runs / stats.maxOverRuns) * 70)}px`,
                      background: o.wickets > 0 ? 'linear-gradient(180deg, #ef4444, #991b1b)' : 'linear-gradient(180deg, #10b981, #065f46)'
                    }} />
                    <span style={{ fontSize: 10, color: '#64748b' }}>O{o.over}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Ball-by-Ball Commentary */}
            <div className="kb-card">
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 10 }}>
                <h4 style={{ margin: 0, fontSize: 15 }}>🎙️ Live Ball-by-Ball Commentary</h4>
                <span style={{ fontSize: 12, color: '#64748b' }}>AI-generated (non-blocking)</span>
              </div>
              <div style={{ maxHeight: 420, overflowY: 'auto', paddingRight: 6 }}>
                {[...balls].reverse().slice(0, 25).map((b) => (
                  <div key={b.seq} style={{ display: 'flex', gap: 12, padding: '12px 0', borderBottom: '1px solid #1e293b' }}>
                    <div style={{ minWidth: 36, height: 36, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 800, background: ballBadgeColor(b), color: '#fff' }}>
                      {ballLabel(b)}
                    </div>
                    <div style={{ flex: 1 }}>
                      <div style={{ fontSize: 14 }}>
                        <b style={{ color: '#38bdf8' }}>{b.over_number}.{b.ball_in_over}</b>{' '}
                        {b.bowler} to {b.batsman}{' '}
                        <span style={{ color: b.is_wicket ? '#f87171' : '#e2e8f0', fontWeight: 700 }}>
                          {b.is_wicket ? '· WICKET!' : `· ${b.runs_batter + b.extras} run(s)`}
                        </span>
                      </div>
                      {b.commentary && <div style={{ fontSize: 13, color: '#94a3b8', marginTop: 4, lineHeight: 1.45 }}>{b.commentary}</div>}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN: Interactive Hub (Predictions, Leaderboard, Chat, Ask AI) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
            <div className="kb-card" style={{ padding: 6, display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6 }}>
              {[['predict', '🎯 Predict'], ['chat', '💬 Chat'], ['ask', '✨ Ask AI']].map(([id, label]) => (
                <button key={id} onClick={() => setRightTab(id)} style={{
                  padding: '10px 6px', borderRadius: 10, border: 'none', fontWeight: 700, fontSize: 13, cursor: 'pointer',
                  background: rightTab === id ? '#10b981' : 'transparent', color: rightTab === id ? '#022c22' : '#94a3b8'
                }}>
                  {label}
                </button>
              ))}
            </div>

            {rightTab === 'predict' && (
              <>
                <div className="kb-card">
                  <h4 style={{ margin: '0 0 6px' }}>Predict Runs · Over {nextOver + 1}</h4>
                  <p style={{ margin: '0 0 12px', fontSize: 12, color: '#94a3b8' }}>10 pts exact bucket · 3 pts adjacent bucket</p>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginBottom: 12 }}>
                    {['0-5', '6-10', '11+'].map((b) => (
                      <button key={b} onClick={() => setBucket(b)} style={{
                        padding: '12px 0', borderRadius: 10, fontWeight: 800, fontSize: 15, cursor: 'pointer',
                        background: bucket === b ? '#2563eb' : '#090e1a', color: '#fff',
                        border: bucket === b ? '2px solid #93c5fd' : '1px solid #334155'
                      }}>
                        {b}
                      </button>
                    ))}
                  </div>
                  <button onClick={submitPrediction} className="kb-btn" style={{ width: '100%' }}>
                    {token ? `Lock "${bucket}" for Over ${nextOver + 1}` : 'Login to Lock Prediction'}
                  </button>
                  {predMsg && <div style={{ fontSize: 13, marginTop: 8, color: '#93c5fd', textAlign: 'center' }}>{predMsg}</div>}
                </div>

                <div className="kb-card">
                  <h4 style={{ margin: '0 0 10px' }}>🏆 Live Leaderboard</h4>
                  {leaderboard.length === 0 ? (
                    <div style={{ fontSize: 13, color: '#64748b' }}>No points awarded yet. Lock your prediction!</div>
                  ) : (
                    leaderboard.slice(0, 10).map((u, i) => (
                      <div key={u.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '9px 0', borderBottom: '1px solid #1e293b', fontSize: 13 }}>
                        <span><b>#{i + 1}</b> {u.name}</span>
                        <span style={{ color: '#34d399', fontWeight: 800 }}>{u.points} pts</span>
                      </div>
                    ))
                  )}
                </div>
              </>
            )}

            {rightTab === 'chat' && (
              <div className="kb-card">
                <h4 style={{ margin: '0 0 10px' }}>Live Fan Chat (AI Moderated)</h4>
                <div style={{ height: 340, overflowY: 'auto', marginBottom: 12, paddingRight: 4 }}>
                  {chatMessages.length === 0 ? (
                    <div style={{ fontSize: 13, color: '#64748b' }}>No messages yet. Say hi!</div>
                  ) : (
                    chatMessages.map((m, i) => (
                      <div key={i} style={{ background: '#090e1a', borderRadius: 10, padding: '9px 11px', marginBottom: 7, fontSize: 13, border: '1px solid #1e293b' }}>
                        <b style={{ color: '#34d399' }}>{m.user_name}</b>
                        <div style={{ marginTop: 2 }}>{m.text}</div>
                      </div>
                    ))
                  )}
                </div>
                <form onSubmit={sendChat} style={{ display: 'flex', gap: 8 }}>
                  <input className="kb-input" placeholder={token ? 'Type a message...' : 'Login to chat...'} value={chatText} onChange={(e) => setChatText(e.target.value)} />
                  <button type="submit" className="kb-btn">Send</button>
                </form>
                {chatError && <div style={{ color: '#fca5a5', fontSize: 12, marginTop: 6 }}>{chatError}</div>}
              </div>
            )}

            {rightTab === 'ask' && (
              <div className="kb-card">
                <h4 style={{ margin: '0 0 6px' }}>Ask the Match (SQL-Grounded AI)</h4>
                <p style={{ margin: '0 0 10px', fontSize: 12, color: '#94a3b8' }}>Answers strictly from stored match data.</p>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
                  {['Who is the top scorer?', 'What is the run rate?', 'How many wickets fell?'].map((q) => (
                    <button key={q} type="button" onClick={() => setQuestion(q)} style={{ background: '#090e1a', color: '#cbd5e1', border: '1px solid #334155', borderRadius: 99, padding: '5px 10px', fontSize: 11, cursor: 'pointer' }}>
                      {q}
                    </button>
                  ))}
                </div>
                <form onSubmit={askMatch} style={{ display: 'flex', gap: 8 }}>
                  <input className="kb-input" placeholder="Ask about the match..." value={question} onChange={(e) => setQuestion(e.target.value)} />
                  <button type="submit" className="kb-btn" disabled={asking}>{asking ? '...' : 'Ask'}</button>
                </form>
                {answer && (
                  <div style={{ marginTop: 12, background: '#090e1a', borderLeft: '3px solid #f59e0b', padding: '12px', borderRadius: 8, fontSize: 13, color: '#fde68a', lineHeight: 1.5 }}>
                    {answer}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </main>

      {/* Login Modal */}
      {showAuth && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, zIndex: 50 }}>
          <div className="kb-card" style={{ width: '100%', maxWidth: 380 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h3 style={{ margin: 0 }}>{authMode === 'login' ? 'Login' : 'Create Account'}</h3>
              <button onClick={() => setShowAuth(false)} style={{ background: 'none', border: 'none', color: '#94a3b8', fontSize: 18, cursor: 'pointer' }}>✕</button>
            </div>
            <form onSubmit={handleAuth} style={{ display: 'grid', gap: 10 }}>
              {authMode === 'signup' && <input className="kb-input" placeholder="Name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />}
              <input className="kb-input" type="email" placeholder="Email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required />
              <input className="kb-input" type="password" placeholder="Password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required />
              {authError && <div style={{ color: '#fca5a5', fontSize: 12 }}>{authError}</div>}
              <button type="submit" className="kb-btn" style={{ width: '100%' }}>{authMode === 'login' ? 'Login' : 'Sign Up'}</button>
            </form>
            <div style={{ fontSize: 12, color: '#94a3b8', textAlign: 'center', marginTop: 12 }}>
              {authMode === 'login' ? 'New here? ' : 'Already have an account? '}
              <button onClick={() => setAuthMode(authMode === 'login' ? 'signup' : 'login')} style={{ background: 'none', border: 'none', color: '#34d399', fontWeight: 700, cursor: 'pointer' }}>
                {authMode === 'login' ? 'Sign Up' : 'Login'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}