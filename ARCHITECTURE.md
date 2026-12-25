# Architecture

\\\	ext
[React Client (Vercel)] <-- HTTP / WSS --> [Node.js Express + ws (Render)]
                                                |               |
                                        [Neon PostgreSQL]  [Gemini API (async)]
\\\

## Data Model
- \users\: id, email, password_hash, name, role (\an\ | \dmin\)
- \matches\: id, title, team_a, team_b, status, current_innings, last_seq
- \alls\: match_id, seq (UNIQUE), innings, over_number, ball_in_over, is_legal, batsman, bowler, runs_batter, extras, is_wicket, commentary
- \predictions\: match_id, user_id, innings, over_number (UNIQUE), bucket, points_awarded
- \chat_messages\: match_id, user_id, text

## Key Trade-offs
- **Reconnect Replay:** Server uses a buffer-and-drain pattern per socket so missed balls replay in \seq\ order before live balls with no gaps/duplicates.
- **Non-blocking AI:** Commentary is generated asynchronously after the raw ball is broadcast so LLM latency never slows the live feed.
- **Grounded Q&A:** Stats are aggregated in SQL before passing JSON to Gemini, preventing hallucinated numbers.
