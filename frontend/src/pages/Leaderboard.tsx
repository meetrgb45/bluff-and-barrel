import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { getWsHttpUrl } from '../lib/guestWallet';
import { useActivePlayer } from '../hooks/useActivePlayer';
import { shortenAddress } from '../lib/cardUtils';

type ModeFilter = 'all' | 'basic' | 'devil' | 'chaos' | 'market';

interface LeaderboardRow {
  address: string;
  wins: number;
  gamesPlayed: number;
  winRate: number;
  isBot: boolean;
}

const MODE_TABS: { key: ModeFilter; label: string }[] = [
  { key: 'all', label: 'All Modes' },
  { key: 'basic', label: 'Basic' },
  { key: 'devil', label: 'Devil' },
  { key: 'chaos', label: 'Chaos' },
  { key: 'market', label: 'Market & Barrel' },
];

export default function Leaderboard() {
  const navigate = useNavigate();
  const { address } = useActivePlayer();
  const [mode, setMode] = useState<ModeFilter>('all');
  const [rows, setRows] = useState<LeaderboardRow[]>([]);
  const [totalGames, setTotalGames] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    document.documentElement.classList.add('scrollable');
    return () => document.documentElement.classList.remove('scrollable');
  }, []);

  useEffect(() => {
    let active = true;
    const load = async () => {
      setLoading(true);
      setError('');
      try {
        const res = await fetch(`${getWsHttpUrl()}/leaderboard?mode=${mode}`);
        if (!res.ok) throw new Error('Failed to load leaderboard');
        const data = await res.json();
        if (!active) return;
        setRows(data.players || []);
        setTotalGames(data.totalGames || 0);
      } catch (e: any) {
        if (!active) return;
        setError(e?.message || 'Leaderboard server unavailable');
      } finally {
        if (active) setLoading(false);
      }
    };
    load();
    return () => { active = false; };
  }, [mode]);

  return (
    <div style={{ width: '100%', minHeight: '100vh', padding: '3rem 1rem' }}>
      <div style={{ maxWidth: 820, margin: '0 auto' }}>

        {/* Header */}
        <div style={{ textAlign: 'center', marginBottom: '2rem' }}>
          <h1 style={{ fontSize: '2.5rem', color: '#c9a84c', marginBottom: '0.4rem' }}>Leaderboard</h1>
          <p style={{ color: '#8b7b5a', fontSize: '0.9rem' }}>
            On-chain verified winners across Ethereum Sepolia ({totalGames} completed tables)
          </p>
        </div>

        {/* Mode Filters */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', justifyContent: 'center', marginBottom: '1.5rem' }}>
          {MODE_TABS.map((tab) => (
            <button
              key={tab.key}
              onClick={() => setMode(tab.key)}
              className={`btn ${mode === tab.key ? 'green' : ''}`}
              style={{
                fontSize: '0.8rem',
                padding: '0.4rem 0.9rem',
                opacity: mode === tab.key ? 1 : 0.7,
              }}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Board */}
        <div style={{ borderRadius: '0.7rem', border: '1px solid #3a2a1a', background: '#1a110d', overflow: 'hidden' }}>
          <div style={{
            display: 'grid',
            gridTemplateColumns: '64px 1fr 80px 80px 90px',
            padding: '0.8rem 1.2rem',
            borderBottom: '1px solid #3a2a1a',
            fontSize: '0.75rem',
            color: '#c9a84c',
            letterSpacing: '0.05em',
          }}>
            <span>RANK</span>
            <span>PLAYER</span>
            <span style={{ textAlign: 'right' }}>WINS</span>
            <span style={{ textAlign: 'right' }}>GAMES</span>
            <span style={{ textAlign: 'right' }}>WIN RATE</span>
          </div>

          {loading ? (
            <div style={{ padding: '2.5rem', textAlign: 'center', color: '#8b7b5a', fontSize: '0.85rem' }}>
              Scanning Sepolia game results...
            </div>
          ) : error ? (
            <div style={{ padding: '2rem', textAlign: 'center', color: '#ffb4ab', fontSize: '0.85rem' }}>
              {error}
            </div>
          ) : rows.length === 0 ? (
            <div style={{ padding: '2.5rem', textAlign: 'center', color: '#8b7b5a', fontSize: '0.85rem' }}>
              No completed tables indexed yet for this mode. Play a match to claim #1!
            </div>
          ) : (
            rows.map((r, idx) => {
              const isMe = address && r.address.toLowerCase() === address.toLowerCase();
              const rankColor = idx === 0 ? '#c9a84c' : idx === 1 ? '#dfd5b4' : idx === 2 ? '#b27e66' : '#8b7b5a';
              return (
                <div
                  key={r.address}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '64px 1fr 80px 80px 90px',
                    padding: '0.8rem 1.2rem',
                    borderBottom: idx < rows.length - 1 ? '1px solid rgba(58,42,26,0.5)' : 'none',
                    background: isMe ? 'rgba(34,197,94,0.08)' : 'transparent',
                    alignItems: 'center',
                    fontSize: '0.85rem',
                  }}
                >
                  <span style={{ color: rankColor, fontWeight: 700 }}>#{idx + 1}</span>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', minWidth: 0 }}>
                    <span style={{ fontFamily: 'monospace', color: '#fff7db' }}>{shortenAddress(r.address)}</span>
                    {isMe && (
                      <span style={{ fontSize: '0.6rem', padding: '0.1rem 0.4rem', borderRadius: '0.25rem', background: '#22c55e20', color: '#22c55e', border: '1px solid #22c55e' }}>
                        YOU
                      </span>
                    )}
                    {r.isBot && (
                      <span style={{ fontSize: '0.6rem', padding: '0.1rem 0.4rem', borderRadius: '0.25rem', background: '#c9a84c20', color: '#c9a84c', border: '1px solid #c9a84c' }}>
                        BOT
                      </span>
                    )}
                  </div>
                  <span style={{ textAlign: 'right', color: '#22c55e', fontWeight: 700 }}>{r.wins}</span>
                  <span style={{ textAlign: 'right', color: '#8b7b5a' }}>{r.gamesPlayed}</span>
                  <span style={{ textAlign: 'right', color: '#dfd5b4' }}>{r.winRate}%</span>
                </div>
              );
            })
          )}
        </div>

        {/* Back */}
        <div style={{ textAlign: 'center', marginTop: '2rem' }}>
          <button className="btn" onClick={() => navigate('/')} style={{ padding: '0.5rem 2rem' }}>Back to Home</button>
        </div>

      </div>
    </div>
  );
}
