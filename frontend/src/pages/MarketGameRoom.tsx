import { useEffect, useState, useCallback, useRef } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { usePublicClient, useConnect } from 'wagmi';
import { useZamaSDK, useDecryptPublicValues } from '@zama-fhe/react-sdk';
import { MARKET_BARREL_ADDRESS, MARKET_BARREL_ABI } from '../lib/contracts';
import { MARKET_FEEDS, getMarketByFeedId, fetchMarketPrice, getPythPriceUpdate, type MarketFeed } from '../lib/pyth';
import { CHARACTERS } from '../lib/characters';
import { shortenAddress } from '../lib/cardUtils';
import { useCBluffChips } from '../hooks/useCBluffChips';
import { useGameStore } from '../stores/gameStore';
import { useActivePlayer } from '../hooks/useActivePlayer';
import { formatTxError } from '../lib/gas';
import { getGuestZamaSDK } from '../lib/guestWallet';
import { useWebSocket, wsNotify, wsThinking } from '../hooks/useWebSocket';

const MARKET_STATES = ['WaitingForPlayers', 'Locking', 'Bluffing', 'Settling', 'Spinning', 'GameOver'] as const;
const ZERO_ADDR = '0x0000000000000000000000000000000000000000';
const ZERO_BYTES32 = '0x0000000000000000000000000000000000000000000000000000000000000000';

interface MarketPlayer {
  addr: string;
  alive: boolean;
  characterId: number;
  roundsWon: number;
  hasShield: boolean;
  usedBribe: boolean;
  locked: boolean;
  hasClaimed: boolean;
  publicClaim: number;
}

function LiveSparkline({ prices, startPrice, symbol }: { prices: number[]; startPrice: number | null; symbol: string }) {
  if (prices.length < 2) return <div style={{ height: 100, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8b7b5a', fontSize: '0.75rem' }}>Connecting live {symbol} feed...</div>;
  const all = startPrice ? [...prices, startPrice] : prices;
  const min = Math.min(...all);
  const max = Math.max(...all);
  const range = max - min || 1;
  const w = 480, h = 100;
  const pts = prices.map((p, i) => {
    const x = (i / (prices.length - 1)) * w;
    const y = h - ((p - min) / range) * (h - 16) - 8;
    return `${x},${y}`;
  }).join(' ');
  const areaPts = `0,${h} ${pts} ${w},${h}`;
  const last = prices[prices.length - 1];
  const isUp = startPrice ? last >= startPrice : last >= prices[0];
  const color = isUp ? '#22c55e' : '#e94560';
  const baselineY = startPrice ? h - ((startPrice - min) / range) * (h - 16) - 8 : null;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} style={{ width: '100%', height: 100, display: 'block' }} preserveAspectRatio="none">
      {baselineY !== null && (
        <line x1={0} y1={baselineY} x2={w} y2={baselineY} stroke="#c9a84c" strokeDasharray="5 4" strokeWidth="1.5" opacity={0.85} />
      )}
      <polygon points={areaPts} fill={color} opacity={0.1} />
      <polyline points={pts} fill="none" stroke={color} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}

export default function MarketGameRoom() {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { address, isReady, isGuest, sendTx } = useActivePlayer();
  const { connectors, connect } = useConnect();
  const publicClient = usePublicClient();
  const walletSdk = useZamaSDK();
  const decryptPublic = useDecryptPublicValues();
  const myCharacter = useGameStore((s) => s.myCharacter);
  const setMyCharacter = useGameStore((s) => s.setMyCharacter);

  const isContractDeployed = MARKET_BARREL_ADDRESS.toLowerCase() !== ZERO_ADDR;
  const {
    isDeployed: chipsDeployed,
    balance: chipsBalance,
    canClaim: chipsCanClaim,
    isOperator,
    busy: chipsBusy,
    decryptBalance,
    claimChips,
    authorizeOperator,
  } = useCBluffChips(MARKET_BARREL_ADDRESS);

  const [joinInput, setJoinInput] = useState(searchParams.get('join') || '');
  const [entryStakeInput, setEntryStakeInput] = useState('0');
  const [copiedInvite, setCopiedInvite] = useState(false);
  const [selectedFeed, setSelectedFeed] = useState<MarketFeed>(MARKET_FEEDS[0]);
  const [gameFeed, setGameFeed] = useState<MarketFeed>(MARKET_FEEDS[0]);
  const [wagerPct, setWagerPct] = useState<number>(25); // 10, 25, 50, 100 (% of 250 MAX_ROUND_BET)
  const [selectedDir, setSelectedDir] = useState<0 | 1>(1);
  const [loading, setLoading] = useState('');
  const [error, setError] = useState('');

  const [marketPrice, setMarketPrice] = useState<number | null>(null);
  const [priceHistory, setPriceHistory] = useState<number[]>([]);
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [thinkingMap, setThinkingMap] = useState<Record<string, string>>({});
  const lastWsPriceAtRef = useRef(0);

  const activeMarket = id ? gameFeed : selectedFeed;

  // Chain state
  const [stateIdx, setStateIdx] = useState(0);
  const [round, setRound] = useState(0);
  const [startPrice, setStartPrice] = useState<number | null>(null);
  const [roundEndTime, setRoundEndTime] = useState(0);
  const [challenger, setChallenger] = useState(ZERO_ADDR);
  const [accused, setAccused] = useState(ZERO_ADDR);
  const [pendingSpinner, setPendingSpinner] = useState(ZERO_ADDR);
  const [winner, setWinner] = useState(ZERO_ADDR);
  const [players, setPlayers] = useState<MarketPlayer[]>([]);

  // Live Market feed (shared WS feed primary, Binance fallback) + 1s timer
  useEffect(() => {
    setPriceHistory([]);
    setMarketPrice(null);
    lastWsPriceAtRef.current = 0;
    const tick = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    const pollPrice = async () => {
      // Skip direct Binance poll when shared WS price feed is fresh (< 5s)
      if (Date.now() - lastWsPriceAtRef.current < 5000) return;
      const p = await fetchMarketPrice(activeMarket.binanceSymbol);
      if (p) {
        setMarketPrice(p);
        setPriceHistory((h) => [...h.slice(-59), p]);
      }
    };
    pollPrice();
    const pTimer = setInterval(pollPrice, 3000);
    return () => { clearInterval(tick); clearInterval(pTimer); };
  }, [activeMarket.binanceSymbol]);

  const pollChain = useCallback(async () => {
    if (!id || !publicClient || !isContractDeployed) return;
    try {
      const [summary, feedHex] = await Promise.all([
        publicClient.readContract({
          address: MARKET_BARREL_ADDRESS,
          abi: MARKET_BARREL_ABI,
          functionName: 'getGameSummary',
          args: [BigInt(id)],
        }),
        publicClient.readContract({
          address: MARKET_BARREL_ADDRESS,
          abi: MARKET_BARREL_ABI,
          functionName: 'getGameFeed',
          args: [BigInt(id)],
        }).catch(() => MARKET_FEEDS[0].feedId),
      ]) as [any[], string];

      setGameFeed(getMarketByFeedId(feedHex));

      const pCount = Number(summary[2]);
      setStateIdx(Number(summary[0]));
      setRound(Number(summary[1]));
      setStartPrice(Number(summary[4]) > 0 ? Number(summary[4]) / 100 : null);
      setRoundEndTime(Number(summary[6]));
      setChallenger(summary[7]);
      setAccused(summary[8]);
      setPendingSpinner(summary[9]);
      setWinner(summary[10]);

      const plist = await Promise.all(
        Array.from({ length: pCount }, (_, i) =>
          publicClient.readContract({
            address: MARKET_BARREL_ADDRESS,
            abi: MARKET_BARREL_ABI,
            functionName: 'getPlayer',
            args: [BigInt(id), i],
          })
        )
      ) as any[][];

      setPlayers(plist.map((p) => ({
        addr: p[0],
        alive: p[1],
        characterId: Number(p[2]),
        roundsWon: Number(p[3]),
        hasShield: p[4],
        usedBribe: p[5],
        locked: p[6],
        hasClaimed: p[7],
        publicClaim: Number(p[8]),
      })));
    } catch {}
  }, [id, publicClient, isContractDeployed]);

  useEffect(() => {
    pollChain();
    const t = setInterval(pollChain, 4000);
    return () => clearInterval(t);
  }, [pollChain]);

  useWebSocket(id ? `market:${id}` : null, {
    onStateChanged: pollChain,
    onPrices: (prices) => {
      const p = prices[activeMarket.binanceSymbol];
      if (p) {
        lastWsPriceAtRef.current = Date.now();
        setMarketPrice(p);
        setPriceHistory((h) => [...h.slice(-59), p]);
      }
    },
    onThinking: (addr, action) => {
      setThinkingMap((prev) => {
        const next = { ...prev };
        if (action) next[addr] = action;
        else delete next[addr];
        return next;
      });
    },
  });

  const runTx = async (label: string, fn: () => Promise<`0x${string}`>) => {
    setError('');
    setLoading(label);
    wsThinking(address, label);
    try {
      await fn();
      wsNotify();
      await pollChain();
    } catch (e: any) {
      setError(formatTxError(e));
    } finally {
      wsThinking(address, '');
      setLoading('');
    }
  };

  // ── Lobby view when no :id ──────────────────────────────────────────────────
  if (!id) {
    return (
      <div style={{ width: '100%', height: '100vh', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', position: 'relative' }}>
        <div className="cards-bg">
          {[
            { card: 'ace1', left: '3%', top: '15%', rot: '-12deg' },
            { card: 'king1', left: '88%', top: '8%', rot: '15deg' },
            { card: 'queen1', left: '80%', top: '60%', rot: '-10deg' },
            { card: 'joker1', left: '8%', top: '65%', rot: '22deg' },
          ].map((c, i) => (
            <div key={i} className="floating-card static" style={{ backgroundImage: `url(/playing_card/${c.card}.png)`, left: c.left, top: c.top, ['--rot' as any]: c.rot }} />
          ))}
        </div>

        <div className="paperboard-panel" style={{ position: 'relative', zIndex: 10, width: 440, padding: '2rem', paddingTop: '5rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
          <div style={{ position: 'absolute', top: '-3rem', left: 0, width: '100%', display: 'flex', justifyContent: 'center' }}>
            <div className="game-logo" style={{ position: 'relative' }}>
              <h1 style={{ margin: '2.5rem 3rem', fontSize: '1.5rem', color: '#fff7db', textShadow: '0 0 1px #402011, 0 1px 1px #b27e66, 0 1px 2px #311208, 0 3px 8px #642b18' }}>
                Market &amp; Barrel
              </h1>
              <img src="/banner.png" alt="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain', zIndex: -1, filter: 'drop-shadow(0 1px 1px #604c3d) drop-shadow(0 0 2px #281503) drop-shadow(0 4px 16px #361e08)' }} />
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '0.8rem', color: '#39361a', fontWeight: 600 }}>1-Minute Encrypted {selectedFeed.label} Mode</span>
            <button className="btn" style={{ fontSize: '0.75rem', padding: '0.3rem 0.7rem' }} onClick={() => navigate('/')}>← Home</button>
          </div>
          <p style={{ fontSize: '0.75rem', color: '#39361a', margin: 0, lineHeight: 1.4 }}>
            60s live {selectedFeed.symbol} rounds. Lock encrypted UP/DOWN calls + $CBLUFF wagers, bluff opponents, and survive the revolver.
          </p>

          {!isContractDeployed && (
            <div style={{ padding: '0.6rem', borderRadius: '0.35rem', background: '#2a1a0a', border: '1px solid #5a4a3a', fontSize: '0.7rem', color: '#fff7db' }}>
              Set <code>VITE_MARKET_BARREL_ADDRESS</code> and <code>VITE_CBLUFF_ADDRESS</code> in <code>frontend/.env</code> after deploying to Sepolia.
            </div>
          )}

          {!isReady && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', width: '100%' }}>
              {connectors.map((connector) => (
                <button key={connector.uid} className="btn" style={{ width: '100%', padding: '0.55rem', fontSize: '0.85rem', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.5rem' }}
                  onClick={() => connect({ connector })}>
                  {connector.icon && <img src={connector.icon} alt="" style={{ width: 18, height: 18, borderRadius: '0.2rem' }} />}
                  Connect {connector.name}
                </button>
              ))}
            </div>
          )}

          {isReady && chipsDeployed && (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.45rem 0.7rem', background: '#2a1a0a', border: '1px solid #5a4a3a', borderRadius: '0.4rem', fontSize: '0.75rem' }}>
              <span style={{ color: '#fff7db' }}>
                <span style={{ color: '#c9a84c' }}>$CBLUFF:</span> <strong>{chipsBalance ?? 'Encrypted'}</strong>{' '}
                {chipsBalance === null && <button onClick={decryptBalance} style={{ fontSize: '0.65rem', color: '#c9a84c', textDecoration: 'underline', background: 'none', cursor: 'pointer' }}>Reveal</button>}
              </span>
              {chipsCanClaim && (
                <button onClick={() => claimChips().catch((e: any) => setError(formatTxError(e)))} disabled={!!chipsBusy} className="btn green" style={{ fontSize: '0.65rem', padding: '0.2rem 0.55rem' }}>
                  +1,000 Faucet
                </button>
              )}
            </div>
          )}

          {isContractDeployed && !isOperator && isReady && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem' }}>
              <button className="btn" style={{ width: '100%', fontSize: '0.82rem', padding: '0.5rem' }} disabled={!!chipsBusy}
                onClick={() => authorizeOperator(MARKET_BARREL_ADDRESS).catch((e: any) => setError(formatTxError(e)))}>
                {chipsBusy === 'Authorizing...' ? 'Enabling...' : 'Enable $CBLUFF Bets (1-Time, 7 Days)'}
              </button>
              <span style={{ fontSize: '0.65rem', color: '#5a4a3a', textAlign: 'center' }}>
                Allows this table to hold your $CBLUFF entry &amp; round bets with zero extra popups.
              </span>
            </div>
          )}

          {/* Character carousel */}
          <div style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.45rem' }}>
            <button onClick={() => setMyCharacter((myCharacter - 1 + CHARACTERS.length) % CHARACTERS.length)} style={{ width: 34, height: 34, borderRadius: '50%', background: '#2a1a0a', color: '#dfd5b4', fontSize: '1.1rem', cursor: 'pointer' }}>&lt;</button>
            <div style={{ width: 52, height: 52, borderRadius: '0.3rem', overflow: 'hidden', opacity: 0.4, filter: 'blur(1px)', flexShrink: 0 }}>
              <img src={CHARACTERS[(myCharacter - 1 + CHARACTERS.length) % CHARACTERS.length].img} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.2rem' }}>
              <div style={{ width: 78, height: 78, borderRadius: '0.4rem', overflow: 'hidden', boxShadow: '0 0 12px #c9a84c40' }}>
                <img src={CHARACTERS[myCharacter].img} alt={CHARACTERS[myCharacter].name} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
              </div>
              <span style={{ fontSize: '0.78rem', color: '#2a1a0a', fontWeight: 700 }}>{CHARACTERS[myCharacter].name}</span>
            </div>
            <div style={{ width: 52, height: 52, borderRadius: '0.3rem', overflow: 'hidden', opacity: 0.4, filter: 'blur(1px)', flexShrink: 0 }}>
              <img src={CHARACTERS[(myCharacter + 1) % CHARACTERS.length].img} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
            </div>
            <button onClick={() => setMyCharacter((myCharacter + 1) % CHARACTERS.length)} style={{ width: 34, height: 34, borderRadius: '50%', background: '#2a1a0a', color: '#dfd5b4', fontSize: '1.1rem', cursor: 'pointer' }}>&gt;</button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span style={{ fontSize: '0.75rem', color: '#39361a', whiteSpace: 'nowrap' }}>Market</span>
            <div style={{ display: 'flex', gap: '0.35rem', flex: 1 }}>
              {MARKET_FEEDS.map((m) => (
                <button
                  key={m.key}
                  onClick={() => setSelectedFeed(m)}
                  className={`btn ${selectedFeed.key === m.key ? 'green' : ''}`}
                  style={{ flex: 1, fontSize: '0.75rem', padding: '0.4rem 0', opacity: selectedFeed.key === m.key ? 1 : 0.65 }}
                >
                  {m.symbol}
                </button>
              ))}
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span style={{ fontSize: '0.75rem', color: '#39361a', whiteSpace: 'nowrap' }}>Table Stake ($CBLUFF)</span>
            <input value={entryStakeInput} onChange={(e) => setEntryStakeInput(e.target.value)} placeholder="0 = Free"
              style={{ flex: 1, padding: '0.45rem 0.8rem', borderRadius: '0.3rem', background: '#3b260031', color: '#fff', fontSize: '0.9rem', boxShadow: '0 0 2px #85733f, 0 2px 8px #514522 inset' }} />
          </div>

          <button className="btn green" style={{ fontSize: '1.1rem', padding: '0.65rem' }} disabled={!isContractDeployed || !isReady || !!loading} onClick={() => runTx('Creating...', async () => {
            const stake = BigInt(Math.floor((parseFloat(entryStakeInput) || 0) * 1e6));
            const hash = await sendTx({
              address: MARKET_BARREL_ADDRESS, abi: MARKET_BARREL_ABI,
              functionName: 'createGameWithFeed', args: [myCharacter, stake, selectedFeed.feedId],
            });
            const rec = await publicClient!.waitForTransactionReceipt({ hash });
            const log = rec.logs.find(l => l.address.toLowerCase() === MARKET_BARREL_ADDRESS.toLowerCase() && l.topics.length >= 2);
            const gid = log ? Number(BigInt(log.topics[1]!)) : 0;
            navigate(`/market/${gid}`);
            return hash;
          })}>
            {loading || 'Create Market Table'}
          </button>

          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <input placeholder="Table #" value={joinInput} onChange={(e) => setJoinInput(e.target.value)}
              style={{ flex: 1, padding: '0.5rem 0.8rem', borderRadius: '0.4rem', background: '#3b260031', color: '#fff', fontSize: '0.95rem', boxShadow: '0 0 2px #85733f, 0 2px 8px #514522 inset, 0 0 6px #b9974d inset' }} />
            <button className="btn" style={{ padding: '0.5rem 1.1rem' }} disabled={!isContractDeployed || !isReady || !joinInput || !!loading} onClick={() => runTx('Joining...', async () => {
              const hash = await sendTx({
                address: MARKET_BARREL_ADDRESS, abi: MARKET_BARREL_ABI,
                functionName: 'joinGame', args: [BigInt(joinInput), myCharacter], gameId: Number(joinInput),
              });
              navigate(`/market/${joinInput}`);
              return hash;
            })}>Sit Down</button>
          </div>
          {error && (
            <div style={{ padding: '0.5rem', background: 'rgba(139,26,26,0.2)', border: '1px solid #8b1a1a', borderRadius: '0.3rem', fontSize: '0.65rem', color: '#ffb4ab', wordBreak: 'break-all' }}>
              {error}
            </div>
          )}
        </div>
      </div>
    );
  }

  // ── Active Game Table ───────────────────────────────────────────────────────
  const stateName = MARKET_STATES[stateIdx] || 'WaitingForPlayers';
  const myPlayer = players.find((p) => p.addr.toLowerCase() === address?.toLowerCase());
  const isHost = players[0]?.addr?.toLowerCase() === address?.toLowerCase();
  const secsLeft = Math.max(0, roundEndTime - nowSec);
  const canSettleNow = roundEndTime > 0 && nowSec >= roundEndTime + 2; // 2s buffer for Sepolia block.timestamp
  const roundClosing = (stateName === 'Locking' || stateName === 'Bluffing') && secsLeft <= 4;
  const maxRoundBet = 250; // $CBLUFF
  const wagerDisplay = Math.max(10, Math.round((maxRoundBet * wagerPct) / 100));
  const priceDelta = startPrice && marketPrice ? marketPrice - startPrice : null;

  const phaseHint =
    stateName === 'WaitingForPlayers'
      ? !myPlayer
        ? 'Join this table below to play!'
        : players.length < 2
          ? 'Share the invite link — need at least 2 players to start.'
          : isHost
            ? 'Ready! Click Start 1-Min Market to lock the Target Price.'
            : 'Waiting for the host to start the 1-min round...'
      : stateName === 'Locking' || stateName === 'Bluffing'
        ? secsLeft === 0
          ? '60s Candle finished! Anyone can click Settle 60s Candle below.'
          : !myPlayer?.locked
            ? `Step 1: Pick ▲ UP or ▼ DOWN vs Target ($${startPrice?.toLocaleString() ?? '...'}), then Lock your secret bet.`
            : !myPlayer?.hasClaimed
              ? 'Step 2: Secret bet locked! Claim ▲ UP or ▼ DOWN publicly (tell the truth or bluff!).'
              : 'Step 3: If an opponent claimed, click CALL LIAR! on them before the timer hits 0s—or wait to Settle.'
        : stateName === 'Settling'
          ? 'A LIAR challenge happened! Reveal & verify the accused player’s encrypted bet via Zama KMS.'
          : stateName === 'Spinning'
            ? 'Revolver time! The loser of the challenge must pull the trigger.'
            : 'Match complete!';

  const copyInvite = () => {
    const url = `${window.location.origin}/market/${id}`;
    navigator.clipboard.writeText(url);
    setCopiedInvite(true);
    setTimeout(() => setCopiedInvite(false), 2000);
  };

  return (
    <div style={{ width: '100%', height: '100vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
      {/* Top Bar */}
      <nav style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '0.5rem 1rem', borderBottom: '1px solid #3a2a1a', background: 'rgba(0,0,0,0.3)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.7rem' }}>
          <button className="btn" style={{ fontSize: '0.7rem', padding: '0.25rem 0.6rem' }} onClick={() => navigate('/market')}>← Exit</button>
          <span style={{ fontSize: '0.8rem', color: '#c9a84c' }}>MARKET #{id} · Round {round}</span>
          <span style={{ fontSize: '0.7rem', color: '#8b7b5a' }}>{stateName}</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '1rem' }}>
          <span style={{ fontSize: '0.85rem', color: '#dfd5b4', fontFamily: 'monospace' }}>
            {activeMarket.label} {marketPrice ? `$${marketPrice.toLocaleString()}` : '...'}
          </span>
          {roundEndTime > 0 && (
            <span style={{ fontSize: '0.85rem', fontWeight: 700, color: secsLeft <= 10 ? '#e94560' : '#22c55e' }}>
              ⏱ {secsLeft}s
            </span>
          )}
        </div>
      </nav>

      {/* Progress Bar */}
      {roundEndTime > 0 && (
        <div style={{ width: '100%', height: 4, background: '#2a1a0a' }}>
          <div style={{ width: `${Math.min(100, (secsLeft / 60) * 100)}%`, height: '100%', background: secsLeft <= 10 ? '#e94560' : '#c9a84c', transition: 'width 1s linear' }} />
        </div>
      )}

      {/* Opponents */}
      <div style={{ display: 'flex', justifyContent: 'center', gap: '2rem', padding: '1rem 1.5rem', flexWrap: 'wrap' }}>
        {players.filter((p) => p.addr.toLowerCase() !== address?.toLowerCase()).map((p, i) => {
          const char = CHARACTERS[p.characterId % CHARACTERS.length];
          const canChallenge = stateName === 'Bluffing' && p.alive && p.hasClaimed && challenger === ZERO_ADDR && secsLeft > 0;
          return (
            <div key={i} style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.4rem', opacity: p.alive ? 1 : 0.4 }}>
              <div className={`player-card ${!p.alive ? 'dead' : ''}`} style={{ backgroundImage: `url(${p.alive ? char.img : char.dead})`, width: 100, height: 100 }}>
                <span className="player-name" style={{ fontSize: '0.7rem' }}>{char.name}</span>
              </div>
              <span style={{ fontSize: '0.65rem', color: '#8b7b5a', fontFamily: 'monospace' }}>{shortenAddress(p.addr)}</span>
              {thinkingMap[p.addr.toLowerCase()] && (
                <span style={{ fontSize: '0.62rem', color: '#c9a84c', fontStyle: 'italic' }}>
                  {thinkingMap[p.addr.toLowerCase()]}
                </span>
              )}
              <div style={{ display: 'flex', gap: '0.35rem', fontSize: '0.7rem', color: '#dfd5b4' }}>
                <span>{p.locked ? 'Locked' : 'Waiting'}</span>
                {p.hasShield && <span style={{ color: '#c9a84c' }}>[Shield]</span>}
                {p.hasClaimed && (
                  <span style={{ color: p.publicClaim === 1 ? '#5fcc5f' : '#e94560', fontWeight: 700 }}>
                    {p.publicClaim === 1 ? 'Claimed ▲ UP' : 'Claimed ▼ DOWN'}
                  </span>
                )}
              </div>
              {canChallenge && !roundClosing && (
                <button className="btn red" style={{ fontSize: '0.7rem', padding: '0.25rem 0.7rem' }} disabled={!!loading}
                  title="Challenge if you think their secret bet was the opposite"
                  onClick={() => runTx('Calling LIAR...', () => sendTx({
                    address: MARKET_BARREL_ADDRESS, abi: MARKET_BARREL_ABI,
                    functionName: 'callLiar', args: [BigInt(id), p.addr as `0x${string}`], gameId: Number(id),
                  }))}>
                  CALL LIAR!
                </button>
              )}
            </div>
          );
        })}
      </div>

      {/* Center Chart & Phase Controls */}
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '0 1.5rem', gap: '0.75rem' }}>
        {/* Plain-English Phase Guide */}
        <div style={{ width: '100%', maxWidth: 540, textAlign: 'center', padding: '0.4rem 0.8rem', borderRadius: '0.4rem', background: 'rgba(201,168,76,0.12)', border: '1px solid rgba(201,168,76,0.35)', fontSize: '0.76rem', color: '#fff7db' }}>
          {phaseHint}
        </div>

        {/* Cardboard Price Chart */}
        <div className="paperboard-panel" style={{ width: '100%', maxWidth: 540, padding: '0.9rem 1rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.4rem' }}>
            <div style={{ display: 'flex', alignItems: 'baseline', gap: '0.6rem' }}>
              <span style={{ fontSize: '0.9rem', fontWeight: 700, color: '#2a1a0a' }}>{activeMarket.symbol}</span>
              <span style={{ fontSize: '1.05rem', fontWeight: 700, fontFamily: 'monospace', color: '#2a1a0a' }}>
                {marketPrice ? `$${marketPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '...'}
              </span>
              {priceDelta !== null && (
                <span style={{ fontSize: '0.75rem', fontWeight: 700, fontFamily: 'monospace', color: priceDelta >= 0 ? '#166534' : '#991b1b' }}>
                  {priceDelta >= 0 ? `▲ +$${priceDelta.toFixed(2)} (UP)` : `▼ -$${Math.abs(priceDelta).toFixed(2)} (DOWN)`}
                </span>
              )}
            </div>
            <span style={{ fontSize: '0.72rem', color: '#39361a', fontWeight: 600 }}>
              {startPrice ? `Target: $${startPrice.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : 'Target sets on Start'}
            </span>
          </div>

          <div style={{ borderRadius: '0.45rem', background: '#1a110d', padding: '0.35rem 0.4rem', border: '1px solid #5a4a3a' }}>
            <LiveSparkline prices={priceHistory} startPrice={startPrice} symbol={activeMarket.symbol} />
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.66rem', color: '#5a4a3a' }}>
            <span>Dashed gold line = Target Price (Round Start)</span>
            <span>{challenger !== ZERO_ADDR ? `Challenge: ${shortenAddress(challenger)} vs ${shortenAddress(accused)}` : '60s Chainlink Settlement'}</span>
          </div>
        </div>

        {stateName === 'WaitingForPlayers' && (
          <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '0.6rem', alignItems: 'center' }}>
            <p style={{ color: '#c9a84c', fontSize: '0.9rem', margin: 0 }}>Waiting for players ({players.length}/4)...</p>
            <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', justifyContent: 'center' }}>
              <button className="btn" style={{ fontSize: '0.8rem', padding: '0.45rem 1rem' }} onClick={copyInvite}>
                {copiedInvite ? 'Copied Invite Link!' : 'Copy Invite Link'}
              </button>
              {!myPlayer && (
                !isReady ? (
                  <button className="btn green" onClick={() => connectors[0] && connect({ connector: connectors[0] })}>Connect Wallet to Join</button>
                ) : (
                  <button className="btn green" disabled={!!loading} onClick={() => runTx('Joining...', () => sendTx({
                    address: MARKET_BARREL_ADDRESS, abi: MARKET_BARREL_ABI,
                    functionName: 'joinGame', args: [BigInt(id), myCharacter], gameId: Number(id),
                  }))}>Sit Down (Join Table #{id})</button>
                )
              )}
              {isHost && players.length >= 2 && (
                <button className="btn green" disabled={!!loading} onClick={() => runTx('Starting...', async () => {
                  const { updateData, fee } = await getPythPriceUpdate(publicClient!, activeMarket.feedId);
                  return sendTx({
                    address: MARKET_BARREL_ADDRESS, abi: MARKET_BARREL_ABI,
                    functionName: 'startGame', args: [BigInt(id), updateData], value: fee, gameId: Number(id),
                  });
                })}>Start 1-Min Market</button>
              )}
            </div>
          </div>
        )}

        {(stateName === 'Locking' || stateName === 'Bluffing') && secsLeft === 0 && (
          <button className="btn green" disabled={!!loading || !canSettleNow} onClick={() => runTx('Settling candle...', async () => {
            const { updateData, fee } = await getPythPriceUpdate(publicClient!, activeMarket.feedId);
            return sendTx({
              address: MARKET_BARREL_ADDRESS, abi: MARKET_BARREL_ABI,
              functionName: 'settleMarketRound', args: [BigInt(id), updateData], value: fee, gameId: Number(id),
            });
          })}>
            {loading || (!canSettleNow ? 'Confirming 60s block...' : 'Settle 60s Candle')}
          </button>
        )}

        {stateName === 'Settling' && (
          <button className="btn red" disabled={!!loading} onClick={() => runTx('Resolving KMS proof...', async () => {
            const handle = await publicClient!.readContract({
              address: MARKET_BARREL_ADDRESS, abi: MARKET_BARREL_ABI,
              functionName: 'getPendingChallengeHandle', args: [BigInt(id)],
            }) as `0x${string}`;
            if (!handle || handle === ZERO_BYTES32) throw new Error('No challenge handle');
            const dec = await decryptPublic.mutateAsync([handle]);
            return sendTx({
              address: MARKET_BARREL_ADDRESS, abi: MARKET_BARREL_ABI,
              functionName: 'publishMarketResult', args: [BigInt(id), dec.abiEncodedClearValues, dec.decryptionProof], gameId: Number(id),
            });
          })}>
            {loading || 'Reveal & Resolve Challenge (KMS)'}
          </button>
        )}

        {stateName === 'Spinning' && (
          <div style={{ textAlign: 'center', display: 'flex', flexDirection: 'column', gap: '0.6rem', alignItems: 'center' }}>
            <p style={{ color: '#e94560', fontSize: '1rem', margin: 0 }}>
              {pendingSpinner.toLowerCase() === address?.toLowerCase() ? 'Your turn to pull the trigger!' : `Waiting for ${shortenAddress(pendingSpinner)} to spin...`}
            </p>
            <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', justifyContent: 'center' }}>
              <button className="btn red" disabled={!!loading} onClick={() => runTx('Pulling trigger...', async () => {
                const handle = await publicClient!.readContract({
                  address: MARKET_BARREL_ADDRESS, abi: MARKET_BARREL_ABI,
                  functionName: 'getPendingSpinHandle', args: [BigInt(id)],
                }) as `0x${string}`;
                const dec = await decryptPublic.mutateAsync([handle]);
                const { updateData, fee } = await getPythPriceUpdate(publicClient!);
                return sendTx({
                  address: MARKET_BARREL_ADDRESS, abi: MARKET_BARREL_ABI,
                  functionName: 'publishSpinResult', args: [BigInt(id), dec.abiEncodedClearValues, dec.decryptionProof, updateData], value: fee, gameId: Number(id),
                });
              })}>Pull Trigger</button>

              {pendingSpinner.toLowerCase() === address?.toLowerCase() && !myPlayer?.usedBribe && (
                <button className="btn" disabled={!!loading} onClick={() => runTx('Bribing dealer...', async () => {
                  const { updateData, fee } = await getPythPriceUpdate(publicClient!);
                  return sendTx({
                    address: MARKET_BARREL_ADDRESS, abi: MARKET_BARREL_ABI,
                    functionName: 'bribeDealer', args: [BigInt(id), updateData], value: fee, gameId: Number(id),
                  });
                })}>💸 Bribe (500 $CBLUFF)</button>
              )}

              {pendingSpinner.toLowerCase() !== address?.toLowerCase() && (
                <button className="btn" disabled={!!loading} onClick={() => runTx('Forcing double spin...', () => sendTx({
                  address: MARKET_BARREL_ADDRESS, abi: MARKET_BARREL_ABI,
                  functionName: 'forceDoubleSpin', args: [BigInt(id)], gameId: Number(id),
                }))}>💀 Force Double Spin (250)</button>
              )}
            </div>
          </div>
        )}

        {stateName === 'GameOver' && (
          <div style={{ textAlign: 'center' }}>
            <h2 style={{ color: '#c9a84c' }}>WINNER: {shortenAddress(winner)}</h2>
            <button className="btn green" onClick={() => navigate('/market')}>Play Again</button>
          </div>
        )}

        {error && (
          <div style={{ maxWidth: 520, padding: '0.45rem 0.8rem', background: 'rgba(139,26,26,0.25)', border: '1px solid #8b1a1a', borderRadius: '0.35rem', fontSize: '0.7rem', color: '#ffb4ab', textAlign: 'center' }}>
            {error}
          </div>
        )}
      </div>

      {/* Bottom Player Controls */}
      {myPlayer?.alive && (stateName === 'Locking' || stateName === 'Bluffing') && (
        <div style={{ padding: '0.9rem 1.5rem', borderTop: '1px solid #3a2a1a', background: 'rgba(0,0,0,0.6)', display: 'flex', flexDirection: 'column', gap: '0.6rem', alignItems: 'center' }}>
          {roundClosing ? (
            <span style={{ fontSize: '0.8rem', color: '#c9a84c' }}>
              {secsLeft > 0 ? `Candle closing in ${secsLeft}s — bets locked for settlement` : 'Candle closed — click Settle 60s Candle above'}
            </span>
          ) : !myPlayer.locked ? (
            <>
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'center' }}>
                <button className={`btn ${selectedDir === 1 ? 'green' : ''}`} style={{ opacity: selectedDir === 1 ? 1 : 0.5 }} onClick={() => setSelectedDir(1)}>▲ UP (Higher)</button>
                <button className={`btn ${selectedDir === 0 ? 'red' : ''}`} style={{ opacity: selectedDir === 0 ? 1 : 0.5 }} onClick={() => setSelectedDir(0)}>▼ DOWN (Lower)</button>
                {[10, 25, 50, 100].map((pct) => (
                  <button key={pct} className={`btn ${wagerPct === pct ? 'green' : ''}`} style={{ fontSize: '0.75rem', padding: '0.35rem 0.65rem', opacity: wagerPct === pct ? 1 : 0.65 }} onClick={() => setWagerPct(pct)}>
                    {pct === 100 ? 'MAX' : `${pct}%`}
                  </button>
                ))}
                <button className="btn green" disabled={!!loading} onClick={() => runTx('Encrypting & locking...', async () => {
                  const activeSdk = isGuest ? getGuestZamaSDK(publicClient!) : walletSdk;
                  const wagerRaw = BigInt(wagerDisplay) * 1_000_000n;
                  const { encryptedValues, inputProof } = await activeSdk.encrypt({
                    values: [
                      { type: 'euint8', value: BigInt(selectedDir) },
                      { type: 'euint64', value: wagerRaw },
                    ],
                    contractAddress: MARKET_BARREL_ADDRESS,
                    userAddress: address!,
                  });
                  return sendTx({
                    address: MARKET_BARREL_ADDRESS, abi: MARKET_BARREL_ABI,
                    functionName: 'lockPrediction',
                    args: [BigInt(id), encryptedValues[0], encryptedValues[1], inputProof],
                    gameId: Number(id),
                  });
                })}>
                  {loading || `Lock ${wagerDisplay} $CBLUFF`}
                </button>
              </div>
            </>
          ) : (
            <div style={{ display: 'flex', gap: '0.6rem', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center' }}>
              <span style={{ fontSize: '0.75rem', color: '#abcfb8' }}>Secret Bet Locked — Now Bluff or Tell Truth:</span>
              <button className="btn green" style={{ fontSize: '0.75rem', padding: '0.4rem 0.9rem' }} disabled={!!loading}
                onClick={() => runTx('Claiming UP...', () => sendTx({
                  address: MARKET_BARREL_ADDRESS, abi: MARKET_BARREL_ABI, functionName: 'makeClaim', args: [BigInt(id), 1], gameId: Number(id),
                }))}>Claim ▲ UP</button>
              <button className="btn red" style={{ fontSize: '0.75rem', padding: '0.4rem 0.9rem' }} disabled={!!loading}
                onClick={() => runTx('Claiming DOWN...', () => sendTx({
                  address: MARKET_BARREL_ADDRESS, abi: MARKET_BARREL_ABI, functionName: 'makeClaim', args: [BigInt(id), 0], gameId: Number(id),
                }))}>Claim ▼ DOWN</button>
              {!myPlayer.hasShield && (
                <button className="btn" style={{ fontSize: '0.75rem', padding: '0.4rem 0.9rem' }} disabled={!!loading}
                  onClick={() => runTx('Buying Shield...', () => sendTx({
                    address: MARKET_BARREL_ADDRESS, abi: MARKET_BARREL_ABI, functionName: 'buyShield', args: [BigInt(id)], gameId: Number(id),
                  }))}>Buy Shield (300 $CBLUFF)</button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
