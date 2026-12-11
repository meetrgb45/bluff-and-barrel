import { ethers } from 'ethers';

const RPC_URL = process.env.ETH_SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
const provider = new ethers.JsonRpcProvider(RPC_URL);

const CONTRACTS = {
  basic: process.env.GAME_ADDRESS || '0xBC6a9fF890839424D7e93154d6E7a9340BeB6232',
  devil: process.env.DEVIL_GAME_ADDRESS || '0x9b8eC5d4d603fa7AEB1D50B7b074064c2Cd0DE39',
  chaos: process.env.CHAOS_GAME_ADDRESS || '0xBdd750d59947819b923163AE43722978A264414d',
  market: process.env.MARKET_BARREL_ADDRESS || '0x723A0DD66c6C1640bdb81578A567b2eD67C0298F',
};

const CARD_GAME_ABI = [
  'function nextGameId() external view returns (uint256)',
  'function getGameState(uint256 gameId) external view returns (uint8 state, uint8 round, uint8 targetCard, uint8 currentTurnIndex, uint8 aliveCount, address winner)',
  'function getPlayer(uint256 gameId, uint8 index) external view returns (address addr, bool alive, uint8 points, bool usedExecute, bool usedDoubleSpin, uint8 characterId)',
];

const MARKET_GAME_ABI = [
  'function nextGameId() external view returns (uint256)',
  'function getGameSummary(uint256 gameId) external view returns (uint8 state, uint8 round, uint8 playerCount, uint8 aliveCount, int64 startPrice, uint256 roundStartTime, uint256 roundEndTime, address challenger, address accused, address pendingSpinner, address winner, uint256 totalPot)',
  'function getPlayer(uint256 gameId, uint8 index) external view returns (address addr, bool alive, uint8 characterId, uint8 roundsWon, bool hasShield, bool usedBribe, bool locked, bool hasClaimed, uint8 publicClaim)',
];

const GAMEOVER_STATE = {
  basic: 5,
  devil: 6,
  chaos: 7,
  market: 5,
};

const botAddresses = new Set(
  (process.env.BOT_PRIVATE_KEYS || '')
    .split(',')
    .map((k) => k.trim())
    .filter(Boolean)
    .map((k) => {
      try {
        return new ethers.Wallet(k).address.toLowerCase();
      } catch {
        return '';
      }
    })
    .filter(Boolean)
);

// Indexed finished games: key = `${mode}:${gameId}` => { winner, players: string[] }
const indexedGames = new Map();
const lastScannedId = { basic: 0, devil: 0, chaos: 0, market: 0 };
let syncing = false;
let lastSyncAt = 0;

async function indexSingleGame(mode, gameId) {
  const key = `${mode}:${gameId}`;
  if (indexedGames.has(key)) return true;

  const addr = CONTRACTS[mode];
  if (!addr || addr === ethers.ZeroAddress) return false;

  if (mode === 'market') {
    const c = new ethers.Contract(addr, MARKET_GAME_ABI, provider);
    const s = await c.getGameSummary(gameId);
    if (Number(s.state) !== GAMEOVER_STATE.market || s.winner === ethers.ZeroAddress) return false;
    const pCount = Math.min(4, Number(s.playerCount));
    const players = [];
    for (let i = 0; i < pCount; i++) {
      const p = await c.getPlayer(gameId, i);
      if (p.addr && p.addr !== ethers.ZeroAddress) players.push(p.addr.toLowerCase());
    }
    indexedGames.set(key, { winner: s.winner.toLowerCase(), players });
    return true;
  }

  const c = new ethers.Contract(addr, CARD_GAME_ABI, provider);
  const gs = await c.getGameState(gameId);
  if (Number(gs.state) !== GAMEOVER_STATE[mode] || gs.winner === ethers.ZeroAddress) return false;
  const players = [];
  for (let i = 0; i < 4; i++) {
    const p = await c.getPlayer(gameId, i);
    if (p.addr && p.addr !== ethers.ZeroAddress) players.push(p.addr.toLowerCase());
  }
  indexedGames.set(key, { winner: gs.winner.toLowerCase(), players });
  return true;
}

export async function syncLeaderboard(force = false) {
  if (syncing) return;
  if (!force && Date.now() - lastSyncAt < 30_000) return;
  syncing = true;
  try {
    for (const mode of Object.keys(CONTRACTS)) {
      const addr = CONTRACTS[mode];
      if (!addr || addr === ethers.ZeroAddress) continue;
      const abi = mode === 'market' ? MARKET_GAME_ABI : CARD_GAME_ABI;
      const c = new ethers.Contract(addr, abi, provider);
      const total = Number(await c.nextGameId());
      const start = Math.max(0, lastScannedId[mode]);
      // Scan new games sequentially to avoid RPC burst limits
      for (let gid = start; gid < total; gid++) {
        try {
          const done = await indexSingleGame(mode, gid);
          if (done && gid === lastScannedId[mode]) {
            lastScannedId[mode] = gid + 1;
          }
        } catch {
          // Skip individual RPC errors and continue
        }
      }
    }
    lastSyncAt = Date.now();
  } catch (err) {
    console.warn('[leaderboard] sync error:', err?.shortMessage || err?.message);
  } finally {
    syncing = false;
  }
}

export async function syncLeaderboardGame(mode, gameId) {
  if (!CONTRACTS[mode]) throw new Error(`Unknown mode: ${mode}`);
  return indexSingleGame(mode, Number(gameId));
}

export function getLeaderboard(mode = 'all') {
  const stats = new Map();

  for (const [key, entry] of indexedGames.entries()) {
    const [gameMode] = key.split(':');
    if (mode !== 'all' && gameMode !== mode) continue;

    for (const player of entry.players) {
      if (!stats.has(player)) {
        stats.set(player, {
          address: player,
          wins: 0,
          gamesPlayed: 0,
          isBot: botAddresses.has(player),
        });
      }
      const row = stats.get(player);
      row.gamesPlayed += 1;
      if (player === entry.winner) row.wins += 1;
    }
  }

  const rows = Array.from(stats.values())
    .map((r) => ({
      ...r,
      winRate: r.gamesPlayed > 0 ? Math.round((r.wins / r.gamesPlayed) * 100) : 0,
    }))
    .sort((a, b) => b.wins - a.wins || b.winRate - a.winRate || b.gamesPlayed - a.gamesPlayed);

  return {
    mode,
    totalGames: Array.from(indexedGames.keys()).filter((k) => mode === 'all' || k.startsWith(`${mode}:`)).length,
    players: rows,
    lastUpdated: lastSyncAt,
  };
}

export function warmLeaderboard() {
  syncLeaderboard(true).catch(() => {});
}
