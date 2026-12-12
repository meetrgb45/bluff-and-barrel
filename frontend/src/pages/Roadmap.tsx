import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';

const phases = [
  {
    date: 'Live Now',
    title: 'Bluff & Barrel Modes',
    status: 'live',
    img: '/card-barrel.png',
    desc: 'Basic, Devil, and Chaos card bluffing modes on Ethereum Sepolia. FHE-encrypted hands, Russian Roulette elimination, 0-ETH Guest Mode, Bot Opponents, and USDC / $CBLUFF stakes.',
    items: ['Basic, Devil & Chaos', 'FHE-encrypted hands', '0-ETH Guest Mode', 'Bot opponents', 'USDC & $CBLUFF'],
    cards: ['ace1', 'devil1', 'chaos1'],
  },
  {
    date: 'Live Now',
    title: 'Market & Barrel',
    status: 'live',
    img: '/btc-market.png',
    desc: '60-second live BTC, ETH & LINK prediction rounds paired with Russian Roulette. Lock encrypted UP/DOWN calls + $CBLUFF wagers, buy Shields or Bribe the Dealer, and settle via Chainlink Price Feeds.',
    items: ['1-min BTC/ETH/LINK', '$CBLUFF (ERC-7984)', 'Shields & Bribes', 'Chainlink Oracle'],
    cards: ['ace1', 'king1', 'back1'],
  },
  {
    date: 'Up Next',
    title: 'Slot & Barrel',
    status: 'next',
    img: '/slot-barrel.png',
    desc: '3 FHE-encrypted slot reels per player. Claim your symbol count — 777 is wild, and Skulls trigger a high-stakes 2-chamber Death Spin.',
    items: ['3 encrypted reels', '777 wilds', 'Skull Death Spin', 'Symbol bluffing'],
    cards: ['back1', 'king1', 'queen1'],
  },
  {
    date: 'On Hold',
    title: 'Dice & Barrel',
    status: 'paused',
    img: '/dice-barrel.png',
    desc: 'Paused for now — many on-chain dice games already exist, so we are skipping the standard format and will relaunch later with a unique FHE bluffing twist.',
    items: ['Paused / Skipped', 'Future FHE twist', '5 hidden dice', 'All-or-nothing reveal'],
    cards: ['back1', 'joker1', 'ace1'],
  },
  {
    date: 'Mainnet Phase',
    title: '$CBLUFF Coin Mainnet Launch',
    status: 'upcoming',
    img: '/token.png',
    desc: 'Full mainnet launch of $CBLUFF — FHE-shielded confidential ERC-7984 balances where nobody sees your stack, with play-to-earn rewards and universal table stakes.',
    items: ['Mainnet launch', 'Shielded ERC-7984', 'Play-to-earn', 'Table stakes'],
    cards: ['joker1', 'king1', 'ace1'],
  },
  {
    date: 'Mainnet Phase',
    title: 'Character NFTs',
    status: 'upcoming',
    img: '/nft-characters.png',
    desc: 'Your mask, your identity. Mint collectible ERC-721 characters with custom table flair, unique animations, and reduced fees at premium tables.',
    items: ['ERC-721 characters', 'Custom animations', 'Reduced platform fees', 'Exclusive tables'],
    cards: ['back1', 'ace1', 'queen1'],
  },
  {
    date: 'Future',
    title: '16-Player Online Tournaments',
    status: 'upcoming',
    img: '/tournament.png',
    desc: 'Competitive 16-player multi-table bracket tournaments online. Survive each round to reach the final table, with live spectator mode and entry-fee prize pools.',
    items: ['16-player bracket', 'Multi-table elimination', 'Live spectator mode', 'Prize pools'],
    cards: ['ace1', 'devil1', 'chaos1'],
  },
];

const statusColor = {
  live: '#22c55e',
  next: '#c9a84c',
  paused: '#8b7b5a',
  upcoming: '#5a4a3a',
};
const statusLabel = {
  live: 'LIVE',
  next: 'NEXT',
  paused: 'PAUSED',
  upcoming: 'PLANNED',
};

export default function Roadmap() {
  useEffect(() => {
    document.documentElement.classList.add('scrollable');
    return () => document.documentElement.classList.remove('scrollable');
  }, []);

  const navigate = useNavigate();

  return (
    <div style={{ width: '100%', minHeight: '100vh', padding: '3rem 1rem' }}>
      <div style={{ maxWidth: 950, margin: '0 auto' }}>

        {/* Header */}
        <div style={{ textAlign: 'center', marginBottom: '3.5rem' }}>
          <h1 style={{ fontSize: '2.5rem', color: '#c9a84c', marginBottom: '0.5rem' }}>Roadmap</h1>
          <p style={{ color: '#8b7b5a', fontSize: '0.9rem' }}>Building the future of on-chain social deception</p>
        </div>

        {/* Timeline */}
        <div style={{ position: 'relative' }}>
          {/* Center line */}
          <div style={{ position: 'absolute', left: '50%', top: 0, bottom: 0, width: 2, background: '#3a2a1a', transform: 'translateX(-1px)' }} />

          {phases.map((phase, i) => {
            const isLeft = i % 2 === 0;
            const color = statusColor[phase.status as keyof typeof statusColor];
            return (
              <div key={i} style={{ display: 'flex', alignItems: 'stretch', marginBottom: '3.5rem', flexDirection: isLeft ? 'row' : 'row-reverse' }}>
                {/* Card */}
                <div style={{ width: '45%' }}>
                  <div style={{ borderRadius: '0.7rem', overflow: 'hidden', border: `1px solid ${phase.status === 'live' ? '#22c55e40' : '#3a2a1a'}`, background: '#1a110d', position: 'relative', minHeight: 220 }}>
                    {/* Phase image with dark overlay */}
                    <div style={{ position: 'relative', height: 110, overflow: 'hidden' }}>
                      <div style={{
                        position: 'absolute', inset: 0,
                        backgroundImage: `url(${(phase as any).img})`,
                        backgroundSize: 'cover', backgroundPosition: 'center',
                        opacity: phase.status === 'live' ? 0.7 : 0.35,
                      }} />
                      <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(to bottom, transparent 30%, #1a110d 100%)' }} />
                      {/* Cards overlaid for Bluff & Barrel card modes */}
                      {phase.title === 'Bluff & Barrel Modes' && (
                        <div style={{ position: 'absolute', bottom: 0, left: 0, right: 0, display: 'flex', justifyContent: 'center', paddingBottom: '0.5rem' }}>
                          {phase.cards.map((c, j) => (
                            <div key={j} className="playing-card" style={{
                              backgroundImage: `url(/playing_card/${c}.png)`,
                              width: '2.8rem',
                              transform: `rotate(${(j - 1) * 7}deg)`,
                              marginLeft: j > 0 ? '-0.6rem' : 0,
                              opacity: phase.status === 'live' ? 1 : 0.7,
                              filter: 'drop-shadow(0 2px 4px rgba(0,0,0,0.8))',
                            }} />
                          ))}
                        </div>
                      )}
                    </div>
                    {/* Content */}
                    <div style={{ padding: '1rem 1.2rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
                        <p style={{ fontSize: '0.65rem', color: '#c9a84c', letterSpacing: '0.05em', margin: 0 }}>{phase.date}</p>
                        <span style={{
                          fontSize: '0.6rem', padding: '0.15rem 0.5rem', borderRadius: '0.2rem',
                          background: `${color}20`, color, border: `1px solid ${color}`,
                        }}>
                          {statusLabel[phase.status as keyof typeof statusLabel]}
                        </span>
                      </div>
                      <h3 style={{ fontSize: '1.1rem', color: '#fff', margin: '0 0 0.5rem' }}>{phase.title}</h3>
                      <p style={{ fontSize: '0.78rem', color: '#8b7b5a', margin: '0 0 0.7rem', lineHeight: 1.5 }}>{phase.desc}</p>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem' }}>
                        {phase.items.map((item, j) => (
                          <span key={j} style={{ fontSize: '0.6rem', padding: '0.15rem 0.5rem', borderRadius: '1rem', background: '#ffffff10', color: '#8b7b5a', border: '1px solid #3a2a1a' }}>{item}</span>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Center dot */}
                <div style={{ width: '10%', display: 'flex', justifyContent: 'center', paddingTop: '3rem' }}>
                  <div style={{
                    width: 18, height: 18, borderRadius: '50%', zIndex: 2,
                    background: phase.status === 'upcoming' ? '#2a1a0a' : color,
                    border: `3px solid ${color}`,
                    boxShadow: phase.status !== 'upcoming' ? `0 0 12px ${color}60` : 'none',
                  }} />
                </div>

                {/* Empty side */}
                <div style={{ width: '45%' }} />
              </div>
            );
          })}
        </div>

        {/* Back */}
        <div style={{ textAlign: 'center', marginTop: '2rem' }}>
          <button className="btn" onClick={() => navigate('/')} style={{ padding: '0.5rem 2rem' }}>Back to Home</button>
        </div>

      </div>
    </div>
  );
}
