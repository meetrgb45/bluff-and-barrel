# Bluff and Barrel

A fully on-chain, FHE-encrypted card bluffing game with Russian Roulette elimination and USDC stakes. Powered by **Zama fhEVM** on Ethereum Sepolia.

No trusted server. No oracle. Pure cryptographic deception.

---

## How to Play

### Objective
Be the last player standing. Lose a challenge and you face the revolver. Get shot and you're out.

### Setup
- **Guest Mode (No Wallet · 0 ETH)**: Click **Play as Guest** to play any mode (`Basic`, `Devil`, `Chaos`, `Market & Barrel`, and `$CBLUFF` faucet) with zero ETH and zero MetaMask popups.
- **Wallet Mode (MetaMask / WalletConnect)**: Connect a wallet for **USDC** or persistent **`$CBLUFF`** stakes.
- 2–4 players join a table (or click **Add Bot Opponent** for solo play). Host starts the game.

### How No-Wallet (Guest) Mode Works
Guest Mode is still **100% on-chain and FHE-encrypted** — no centralized game state:
1. **Ephemeral Browser Keypair**: On first click of **Play as Guest**, [`guestWallet.ts`](frontend/src/lib/guestWallet.ts) generates a local `viem` private key in `localStorage` (`0 ETH` required).
2. **EIP-712 Gasless Transactions**: Every action (`createGame`, `joinGame`, `startGame`, `dealNextPlayer`, `playCards`, `callLiar`, `publishSpinResult`, `lockPrediction`, etc.) is signed off-chain as an EIP-712 `ForwardRequest` in the browser with **zero popups**.
3. **ERC-2771 Relaying**: The browser `POST`s the signed request to `ws-server` (`/relay/forward`), which sponsors Sepolia gas and calls `BluffForwarder.execute()`.
4. **Verified `_msgSender()`**: All game contracts and `CBluffChips` inherit OpenZeppelin `ERC2771Context`, so on-chain `FHE.allow(card, _msgSender())` grants decryption permission to your guest address.
5. **Client-Side FHE**: [`getGuestZamaSDK()`](frontend/src/lib/guestWallet.ts) initializes `@zama-fhe/sdk/viem` with your local keypair so you can encrypt bets and decrypt your own hand privately without a browser wallet.
- Each player is dealt a hand of encrypted cards — only you can see your own cards.
- A **target card** is announced face-up each round (e.g. "this round is Kings").

### A Turn
On your turn you must play 1–3 cards face-down and **claim they are all the target card** (or Jokers, which are always valid). You don't have to tell the truth.

The next player then has two choices:
- **Play cards** — accept the claim and play their own cards
- **Call LIAR** — challenge the previous player's claim

### Challenge Resolution
When someone calls LIAR, the contract verifies the claim using FHE — the actual card values are compared to the target entirely in encrypted space. Nobody sees the result until the decryption proof is submitted on-chain:

- **Liar caught** (cards didn't match) → the accused spins the revolver
- **Wrong call** (cards were valid) → the accuser spins the revolver

### Russian Roulette
The spinner faces their personal 6-chamber revolver. The bullet position was randomly encrypted at game start — not even the contract knows it until the spin result is decrypted.

- **Click** — safe, game continues with a new round
- **Bang** — player is eliminated

Last player alive wins. If there are USDC stakes, the pot is paid out automatically minus a 5% platform fee.

### Points System (Basic + Devil modes)
Playing cards earns points equal to the number of cards played. Points unlock the **Execute** power-move — spend 5+ points to instantly eliminate the player with the lowest score (once per game).

---

## Game Modes

### Basic
Standard rules. 20-card deck: 6 Aces, 6 Kings, 6 Queens, 2 Jokers. Deal 5 cards per player. Jokers are wild — always count as valid regardless of the target card.

### Devil
Same as Basic but the deck contains 1 Devil card. The Devil can only be played alone (1 card). If the Devil is revealed during a challenge, **all other players** spin the revolver simultaneously — the Devil player is immune. Use it wisely.

### Chaos
Faster, more aggressive. 12-card deck: 5 Kings, 5 Queens, 1 Master, 1 Chaos. 3 cards per player, play exactly 1 per turn.

Challenge resolution differs from Basic:
- **Regular card caught lying** → challenger chooses who gets shot
- **Master card revealed** → accused gets to shoot someone of their choice
- **Chaos card revealed** → all players simultaneously shoot an opponent of their choice

Master and Chaos cards are never considered lies — playing them always passes a challenge.

### Market & Barrel (1-Min Market Mode)
A 60-second-per-round live BTC/USD bluffing mode (`/market`) with **no card deck** (~24 FHE ops/round):
- **Dual-Encrypted Prediction + Wager:** Players lock BOTH their direction (`euint8`: `BULL`/`BEAR`) and wager (`euint64`, capped at `250 $CBLUFF`) in a single Zama input proof.
- **Bluff & Challenge:** Watch the live BTC/USD candle, make public claims (`▲ BULL` / `▼ BEAR`), and call **LIAR!** before the 60s candle closes.
- **Permissionless Pyth Settlement:** Any player can settle the 60s candle using signed Pyth Hermes price updates (`PythPriceOracle`).
- **Pot Survival Power-Ups:** Spend `$CBLUFF` to **Buy Shield 🛡️** (`300`, absorbs 1 `BANG`), **Force Double Spin 💀** (`250`), or **Bribe Dealer 💸** (`500`, skip spin once/game).

### `$CBLUFF` Confidential Chips (ERC-7984)
Built on OpenZeppelin's **ERC-7984** standard (`CBluffChips.sol`):
- Balances and transfers are FHE-encrypted (`euint64`) — opponents cannot inspect your stack on-chain.
- Includes a free **1,000 `$CBLUFF` / hour faucet** (`claim()`) and 1-click **7-day `setOperator` authorization** in the Lobby.

---

## How FHE Makes This Work

The game has two secrecy requirements: your cards must be hidden from other players, and the bullet position must be hidden from everyone (including the contract) until the moment of the shot.

**Card dealing** — each card is generated with `FHE.randEuint8()` and bounded to the deck distribution using encrypted arithmetic. Only the dealing player receives ACL permission via `FHE.allow(card, playerAddress)`. Other players and the contract cannot read the card value.

**Hand decryption** — you click "Reveal Cards" and the frontend calls `sdk.decryption.decryptValues()` from `@zama-fhe/react-sdk`. The Zama Relayer re-encrypts the card under your wallet's public key so only your browser can read it. Keypair and EIP-712 signing are managed automatically by `ZamaProvider`.

**Challenge verification** — when LIAR is called, the contract runs `FHE.eq(card, targetCard)` for each played card, all in encrypted space. The result is an encrypted boolean (`ebool`) — even the contract doesn't know if the claim was valid. `FHE.makePubliclyDecryptable()` marks it for public decryption. Any player's frontend calls `useDecryptPublicValues()`, gets the cleartext result plus a Zama KMS cryptographic proof, and submits both on-chain. `FHE.checkSignatures()` verifies the proof and the state machine advances.

**Bullet / spin** — the bullet position is `FHE.randEuint8()` bounded to chambers 1–6, assigned **once at game start** and never changed. Each time a player spins, a plaintext chamber counter increments and `FHE.eq(bulletPosition, chamberPointer)` computes the result — an `ebool` that gets publicly decrypted via the same proof flow. The counter accumulates across all rounds — survive 5 spins and the 6th is a guaranteed BANG. The result (bang or click) is provably fair and was never visible to anyone until that moment.

---

## Deployed Contracts (Ethereum Sepolia)

```
BluffForwarder:    0x8B67356514b9E7BCF5af3EEb67950C37E3DA411a
Revolver:          0xdd6acC18886D8c68BCdfB79148313A8Ca66C15d3
CBluffChips:       0x4f0Be815D6D70247E167b3f2D7dA1cfC3713da8C
Basic Game:        0xBC6a9fF890839424D7e93154d6E7a9340BeB6232
Basic Deck:        0xa75D02cd8596c82b47Acf573bBA2F271B2735D63
Devil Game:        0x9b8eC5d4d603fa7AEB1D50B7b074064c2Cd0DE39
Devil Deck:        0x37D87D357f951d919F12484c897c19dbbB5F826a
Chaos Game:        0xBdd750d59947819b923163AE43722978A264414d
Chaos Deck:        0x44be7D331d13FB46129bd263225Dfd9Da31A9410
BtcMiniMarket:     0xBFf04e54F32A03e7ec1e0778ccEF1E66223c1A18
PythPriceOracle:   0xe3774c8A86FdB8B0BF76c5ABcb262A973Aa98cf6
MarketBarrelGame:  0x723A0DD66c6C1640bdb81578A567b2eD67C0298F
```

---

## BTC 1 Min Market *(Beta)*

> **This is a standalone feature in beta.** It currently runs separately from the card game at `/btc-market`. Full integration into the Bluff & Barrel game loop (shield mechanic, in-game points, between-round betting) is planned for a future release.

A 1-minute BTC/USD prediction market where your betting direction is **FHE-encrypted** — nobody can see whether you bet UP or DOWN until after the round ends.

### How it works

1. **Oracle starts a round** — the bot fetches the live BTC/USDT price from Binance and calls `startRound(price)` on-chain.
2. **Players place bets** — select UP ▲ or DOWN ▼. The direction is encrypted client-side using `sdk.encrypt({ type: 'euint8', value })` from `@zama-fhe/sdk` before being sent to the contract. The contract stores it as a `euint8` ciphertext — even the contract cannot read it.
3. **Round ends after 60 seconds** — the oracle calls `finalizeRound(roundId, endPrice)` and the result (UP/DOWN/TIE) is recorded on-chain.
4. **Claim winnings** — winners call `requestClaim()` which marks their encrypted direction publicly decryptable. The frontend calls `publicDecrypt` via the Zama KMS to get the cleartext + cryptographic proof, then submits `claimWithProof()` on-chain. `FHE.checkSignatures()` verifies the KMS proof and pays out points.

### Points system (testing only)

Since this is a beta, there is **no real ETH at stake**. The contract uses a simple on-chain points balance:
- Each bet costs **100 PTS**
- Correct prediction → receive **200 PTS** back (+100 profit)
- Wrong prediction → 100 PTS burned

Points are granted by the contract owner for testing. To add points to a wallet:

```bash
cd contracts
node scripts/add-points.js 0xYourWallet 1000
```

### Running the oracle bot

The oracle bot automatically starts and finalizes 1-minute rounds by fetching the live BTC price from Binance:

```bash
cd contracts
npm run oracle
```

The bot reads `PRIVATE_KEY`, `ETH_SEPOLIA_RPC_URL`, and `BTC_MARKET_ADDRESS` from `contracts/.env`. It polls every 10 seconds — starts a new round if none is open, finalizes and immediately restarts when a round ends.

To stop it: `kill $(cat /tmp/oracle-bot.pid)`

### What's coming in the full integration

- Bet between rounds while waiting for your turn
- Win points that carry over into in-game advantages (shield from a spin, extra cards)
- Tournament mode where BTC market performance affects table buy-ins
- On-chain price feed replacing the centralized oracle bot

---

## Stack

- **Contracts**: Solidity + `@fhevm/solidity` (Zama fhEVM)
- **Frontend**: Vite + React + wagmi v2 + `@zama-fhe/react-sdk` + `@zama-fhe/sdk`
- **Chain**: Ethereum Sepolia (chain ID 11155111)
- **FHE**: Zama fhEVM — `makePubliclyDecryptable` + `publicDecrypt` + `checkSignatures`

---

## Quick Start

```bash
# Frontend
cd frontend
npm install
npm run dev

# Contracts (compile)
cd contracts
npm install
npx hardhat compile

# Deploy
npx hardhat run scripts/deploy-all.ts --network eth-sepolia
```

Set `ETH_SEPOLIA_RPC_URL` and `PRIVATE_KEY` in `contracts/.env`.

### Solo Play, Bots & Guest Mode Relayer (`ws-server`)
`ws-server` powers WebSocket table sync, **Add Bot Opponent** solo play, and the **ERC-2771 Guest Mode gas relayer** (`/relay/forward`):
```bash
cd ws-server
npm install
cp .env.example .env   # set ETH_SEPOLIA_RPC_URL and BOT_PRIVATE_KEYS / RELAYER_PRIVATE_KEY
npm start
```
If `RELAYER_PRIVATE_KEY` is omitted, [`relayer.js`](ws-server/relayer.js) automatically uses the first funded key from `BOT_PRIVATE_KEYS`. Verify at `GET /relay/status`.

---

## Project Structure

```
liarsbar2/
├── contracts/
│   ├── contracts/
│   │   ├── BluffForwarder.sol       # ERC2771Forwarder for Guest Mode
│   │   ├── LiarsBarGame.sol         # Basic mode (ERC2771Context)
│   │   ├── LiarsBarDeck.sol
│   │   ├── LiarsBarDevilGame.sol    # Devil mode (ERC2771Context)
│   │   ├── LiarsBarDevilDeck.sol
│   │   ├── LiarsBarChaosGame.sol    # Chaos mode (ERC2771Context)
│   │   ├── LiarsBarChaosDeck.sol
│   │   ├── LiarsBarRevolver.sol     # Shared revolver
│   │   ├── CBluffChips.sol          # ERC-7984 confidential chips (ERC2771Context)
│   │   ├── MarketBarrelGame.sol     # 1-Min Market & Barrel mode (ERC2771Context)
│   │   ├── PythPriceOracle.sol      # Pyth Pull Oracle adapter
│   │   └── BtcMiniMarket.sol        # BTC 1 Min Market (beta)
│   └── scripts/
│       ├── deploy-all.ts
│       ├── deploy-update.ts         # Deploy full updated suite
│       ├── deploy-pyth-oracle.ts    # Deploy & link PythPriceOracle
│       ├── add-points.js            # Grant test points to a wallet
│       └── oracle-bot.js            # Auto-starts/finalizes 1-min rounds
├── frontend/
│   ├── src/
│   │   ├── pages/
│   │   │   ├── Landing.tsx
│   │   │   ├── Lobby.tsx
│   │   │   ├── GameRoom.tsx
│   │   │   ├── MarketGameRoom.tsx   # /market (1-Min Market & Barrel)
│   │   │   ├── Roadmap.tsx
│   │   │   └── BtcMarket.tsx        # /btc-market standalone page
│   │   ├── hooks/         # useActivePlayer, useMyHand, useChallenge, useSpin, useGameState, useCBluffChips
│   │   ├── lib/
│   │   │   ├── contracts.ts
│   │   │   ├── guestWallet.ts       # Ephemeral guest key, EIP-712 relay, @zama-fhe/sdk/viem
│   │   │   ├── pyth.ts              # Hermes VAA fetch + update fee
│   │   │   ├── btcMarket.ts         # BtcMiniMarket ABI + helpers
│   │   │   ├── wagmi.ts
│   │   │   └── gas.ts
│   │   └── stores/        # gameStore.ts
└── ws-server/
    ├── server.js          # WebSocket relay + /bots + /relay endpoints
    ├── relayer.js         # ERC-2771 ForwardRequest verifier & gas sponsor
    ├── bots.js            # Sepolia bot opponent runner
    └── .env.example
```

---

## Docs

- [ARCHITECTURE.md](./ARCHITECTURE.md) — system diagrams + FHE flow
- [CONTRACTS.md](./CONTRACTS.md) — contract ABI reference
