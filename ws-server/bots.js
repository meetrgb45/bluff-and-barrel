import { ethers } from 'ethers';

const RPC_URL = process.env.ETH_SEPOLIA_RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';

const ADDRESSES = {
  basic: process.env.GAME_ADDRESS || '0xcd3D4DA84B2fDEBe2a874560AF91244EDfEe1f91',
  devil: process.env.DEVIL_GAME_ADDRESS || '0x2FaB9916571955f61596A2bBe80fe611F2549f4A',
  chaos: process.env.CHAOS_GAME_ADDRESS || '0xF400F557e9AD4d5cb23bd98Af2ADf658fAD0B4fC',
};

const DECK_ADDRESSES = {
  basic: process.env.DECK_ADDRESS || '0x58B990338Ee1C70d6D356d7EFe38C1bd6D4452Dd',
  devil: process.env.DEVIL_DECK_ADDRESS || '0xf55b47B02e1e2152f75360e498aBb83aF88F4E0f',
  chaos: process.env.CHAOS_DECK_ADDRESS || '0x6b3C0eB65366Ea65AfCD0F4cB40989b5cbCb9392',
};

const GAME_ABI = [
  'function joinGame(uint256 gameId, uint8 characterId) external',
  'function playCards(uint256 gameId, uint8[] calldata cardIndices) external',
  'function playCard(uint256 gameId, uint8 cardIndex) external',
  'function callLiar(uint256 gameId) external',
  'function chooseTarget(uint256 gameId, address target) external',
  'function chooseTargetMulti(uint256 gameId, address target) external',
  'function getGameState(uint256 gameId) external view returns (uint8 state, uint8 round, uint8 targetCard, uint8 currentTurnIndex, uint8 aliveCount, address winner)',
  'function getPlayer(uint256 gameId, uint8 index) external view returns (address addr, bool alive, uint8 points, bool usedExecute, bool usedDoubleSpin, uint8 characterId)',
  'function getLastClaim(uint256 gameId) external view returns (address claimant, uint8 count)',
  'function getShooter(uint256 gameId) external view returns (address)',
];

const DECK_ABI = [
  'function cardPlayed(uint256 rid, address player, uint8 index) external view returns (bool)',
];

const STATE_MAPS = {
  basic: ['WaitingForPlayers', 'Dealing', 'PlayerTurn', 'Challenging', 'Spinning', 'GameOver'],
  devil: ['WaitingForPlayers', 'Dealing', 'PlayerTurn', 'Challenging', 'Spinning', 'MultiSpinning', 'GameOver'],
  chaos: ['WaitingForPlayers', 'Dealing', 'PlayerTurn', 'Challenging', 'Targeting', 'MultiTargeting', 'Shooting', 'GameOver'],
};

const provider = new ethers.JsonRpcProvider(RPC_URL);
const rawKeys = (process.env.BOT_PRIVATE_KEYS || '')
  .split(',')
  .map((k) => k.trim())
  .filter(Boolean);

const bots = rawKeys.map((k) => new ethers.Wallet(k, provider));
const activeGames = new Map(); // key: `${mode}:${gameId}` => { mode, gameId, busy, notify }

export function getBotStatus() {
  return {
    enabled: bots.length > 0,
    botCount: bots.length,
    addresses: bots.map((b) => b.address),
  };
}

export async function fillBotsForGame(mode, gameId, count = 1, notifyRoom) {
  if (bots.length === 0) {
    throw new Error('No BOT_PRIVATE_KEYS configured on server');
  }
  const gameAddr = ADDRESSES[mode];
  if (!gameAddr) throw new Error(`Unsupported bot mode: ${mode}`);

  const readContract = new ethers.Contract(gameAddr, GAME_ABI, provider);
  const joined = [];

  for (let i = 0; i < Math.min(count, bots.length); i++) {
    const bot = bots[i];
    // Skip if already in game
    let alreadyIn = false;
    for (let s = 0; s < 4; s++) {
      const [addr] = await readContract.getPlayer(gameId, s);
      if (addr.toLowerCase() === bot.address.toLowerCase()) {
        alreadyIn = true;
        break;
      }
    }
    if (alreadyIn) {
      joined.push(bot.address);
      continue;
    }

    const contract = new ethers.Contract(gameAddr, GAME_ABI, bot);
    const charId = (i + 3) % 8;
    const tx = await contract.joinGame(gameId, charId);
    await tx.wait();
    joined.push(bot.address);
    if (notifyRoom) notifyRoom(String(gameId));
  }

  const key = `${mode}:${gameId}`;
  if (!activeGames.has(key)) {
    activeGames.set(key, { mode, gameId: Number(gameId), busy: false, notify: notifyRoom });
  }
  return joined;
}

// Poll active bot games every 4s
setInterval(async () => {
  if (bots.length === 0 || activeGames.size === 0) return;

  for (const [key, entry] of activeGames.entries()) {
    if (entry.busy) continue;
    entry.busy = true;
    try {
      const { mode, gameId, notify } = entry;
      const gameAddr = ADDRESSES[mode];
      const deckAddr = DECK_ADDRESSES[mode];
      const readGame = new ethers.Contract(gameAddr, GAME_ABI, provider);
      const readDeck = new ethers.Contract(deckAddr, DECK_ABI, provider);

      const gs = await readGame.getGameState(gameId);
      const stateName = STATE_MAPS[mode][Number(gs.state)] || 'WaitingForPlayers';

      if (stateName === 'GameOver') {
        activeGames.delete(key);
        entry.busy = false;
        continue;
      }

      if (stateName === 'PlayerTurn') {
        const [turnAddr] = await readGame.getPlayer(gameId, Number(gs.currentTurnIndex));
        const bot = bots.find((b) => b.address.toLowerCase() === turnAddr.toLowerCase());
        if (bot) {
          const [lastClaimant] = await readGame.getLastClaim(gameId);
          const canChallenge =
            lastClaimant !== ethers.ZeroAddress &&
            lastClaimant.toLowerCase() !== bot.address.toLowerCase();

          const maxCards = mode === 'chaos' ? 3 : 5;
          const rid = BigInt(gameId) * 100n + BigInt(gs.round);
          const unplayed = [];
          for (let idx = 0; idx < maxCards; idx++) {
            const played = await readDeck.cardPlayed(rid, bot.address, idx);
            if (!played) unplayed.push(idx);
          }

          const writeGame = new ethers.Contract(gameAddr, GAME_ABI, bot);
          // 25% chance to call LIAR if claim exists, or 100% if out of cards
          if (canChallenge && (unplayed.length === 0 || Math.random() < 0.25)) {
            const tx = await writeGame.callLiar(gameId);
            await tx.wait();
          } else if (unplayed.length > 0) {
            if (mode === 'chaos') {
              const tx = await writeGame.playCard(gameId, unplayed[0]);
              await tx.wait();
            } else {
              const tx = await writeGame.playCards(gameId, [unplayed[0]]);
              await tx.wait();
            }
          }
          if (notify) notify(String(gameId));
        }
      } else if (mode === 'chaos' && (stateName === 'Targeting' || stateName === 'MultiTargeting')) {
        const shooterAddr = await readGame.getShooter(gameId);
        for (const bot of bots) {
          if (stateName === 'Targeting' && bot.address.toLowerCase() !== shooterAddr.toLowerCase()) continue;
          // Pick first alive opponent
          let target = null;
          for (let s = 0; s < 4; s++) {
            const [addr, alive] = await readGame.getPlayer(gameId, s);
            if (alive && addr !== ethers.ZeroAddress && addr.toLowerCase() !== bot.address.toLowerCase()) {
              target = addr;
              break;
            }
          }
          if (target) {
            try {
              const writeGame = new ethers.Contract(gameAddr, GAME_ABI, bot);
              const tx =
                stateName === 'MultiTargeting'
                  ? await writeGame.chooseTargetMulti(gameId, target)
                  : await writeGame.chooseTarget(gameId, target);
              await tx.wait();
              if (notify) notify(String(gameId));
            } catch {}
          }
        }
      }
    } catch (err) {
      console.warn(`[bots] poll ${key} error:`, err?.shortMessage || err?.message);
    } finally {
      entry.busy = false;
    }
  }
}, 4000);
