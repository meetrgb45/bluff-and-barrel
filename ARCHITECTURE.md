# Bluff and Barrel — Architecture

## System Overview

```
┌─────────────────────────────────────────────────────────────┐
│                        BROWSER                               │
│                                                              │
│  React + wagmi + @zama-fhe/react-sdk                        │
│  ┌──────────┐  ┌──────────┐  ┌──────────────┐  ┌──────────┐│
│  │  Lobby   │  │GameRoom  │  │MarketGameRoom│  │  Spin    ││
│  │+$CBLUFF  │  │+BTCWidget│  │(/market)     │  │Animation ││
│  └────┬─────┘  └────┬─────┘  └──────┬───────┘  └────┬─────┘│
│       │              │              │              │          │
│  ┌────▼──────────────▼──────────────▼──────────────▼─────┐  │
│  │              wagmi / viem (wallet + contract calls)    │  │
│  └────────────────────────┬───────────────────────────────┘  │
│                           │                                   │
│  ┌────────────────────────▼───────────────────────────────┐  │
│  │          @zama-fhe/react-sdk + @zama-fhe/sdk           │  │
│  │  useDecryptValues (hand)  │  useDecryptPublicValues     │  │
│  │                           │  (challenge + spin)         │  │
│  └────────────────────────┬───────────────────────────────┘  │
└───────────────────────────┼─────────────────────────────────┘
                            │
            ┌───────────────┼────────────────┐
            │               │                │
            ▼               ▼                ▼
   ┌──────────────┐  ┌─────────────┐  ┌──────────────┐  ┌──────────┐
   │  Eth Sepolia │  │  WebSocket  │  │  Zama KMS    │  │PythHermes│
   │  (contracts) │  │ + BotRunner │  │ (decrypt +   │  │(BTC/USD  │
   │              │  │  (Node.js)  │  │  proofs)     │  │  VAA)    │
   └──────────────┘  └─────────────┘  └──────────────┘  └──────────┘
```

---

## Contract Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│                        LiarsBarRevolver                            │
│  - Per-player encrypted bullet position (euint8, multiply-shift)   │
│  - Chamber pointer (plaintext counter)                             │
│  - beginSpin() / beginDoubleSpin() / spinForTarget() → ebool       │
│  - Authorized by Basic, Devil, Chaos, and MarketBarrelGame         │
└───┬──────────────────┬──────────────────┬──────────────────┬───────┘
    │                  │                  │                  │
    ▼                  ▼                  ▼                  ▼
┌──────────────┐ ┌──────────────┐ ┌──────────────┐ ┌──────────────────┐
│LiarsBarGame  │ │LiarsBarDevil │ │LiarsBarChaos │ │MarketBarrelGame  │
│  (Basic)     │ │Game          │ │Game          │ │ (1-Min Market)   │
│              │ │              │ │              │ │                  │
│ + $CBLUFF    │ │ + MultiSpin  │ │ + Targeting  │ │ + euint8/euint64 │
│   (ERC-7984) │ │              │ │ + Shooting   │ │ + PythPriceOracle│
└──────┬───────┘ └──────┬───────┘ └──────┬───────┘ └────────┬─────────┘
       │                │                │                  │
       ▼                ▼                ▼                  ▼
┌──────────────┐ ┌──────────────┐ ┌──────────────┐ ┌──────────────────┐
│LiarsBarDeck  │ │LiarsBarDevil │ │LiarsBarChaos │ │CBluffChips       │
│              │ │Deck          │ │Deck          │ │(ERC-7984) +      │
│ 20 cards:    │ │ 20 cards:    │ │ 12 cards:    │ │PythPriceOracle   │
│ 6A+6K+6Q+2J  │ │ 5T+1D+6+6+2J │ │ 5K+5Q+1M+1C  │ │(Sepolia BTC/USD) │
└──────────────┘ └──────────────┘ └──────────────┘ └──────────────────┘
```

---

## FHE Data Flow

```
DEAL PHASE
──────────
Contract                    Zama FHE
─────────                   ────────
FHE.randEuint16()   ──►    Generates 16-bit encrypted random value
FHE.shr(FHE.mul(...))►   Multiply-shift scaling to deck size (avoids FHE.rem)
FHE.select(...)    ──►    Card type assignment (constant-time)
FHE.allow(card, player) ►  Player gets ACL permission to decrypt
FHE.allowThis(card)  ►    Contract keeps handle for verification

Player Browser
──────────────
sdk.decryption.decryptValues([{ encryptedValue: handle, contractAddress: deckAddr }])
    → ZamaProvider manages keypair + EIP-712 signing automatically
    → Zama Relayer decrypts privately for that wallet only
    → returns plaintext card value (0-3 or 0-4)


CHALLENGE PHASE
───────────────
Contract                    Zama FHE
─────────                   ────────
FHE.eq(card, target)  ──►  Encrypted comparison
FHE.or(match, isJoker)──►  Wildcard check
FHE.and(all, cardValid)──►  Accumulate result
FHE.makePubliclyDecryptable(result)
                      ──►  Anyone can request decryption

Any Player Browser
──────────────────
useDecryptPublicValues().mutateAsync([handle])
    → Zama Relayer returns cleartext + cryptographic proof
    → contract.publishChallengeResult(bool, abiEncoded, proof)
    → FHE.checkSignatures() verifies proof on-chain


SPIN PHASE
──────────
Contract                    Zama FHE
─────────                   ────────
FHE.eq(bulletPos, ptr) ──►  Encrypted comparison
FHE.makePubliclyDecryptable(fired)
                       ──►  Anyone can request decryption

Any Player Browser
──────────────────
useDecryptPublicValues().mutateAsync([spinHandle])
    → Zama Relayer returns fired=true/false + proof
    → contract.publishSpinResult(bool, abiEncoded, proof)
    → FHE.checkSignatures() verifies → state transitions
```

---

## Game State Machine (Basic Mode)

```
                    ┌─────────────────┐
                    │ WaitingForPlayers│
                    │  (2-4 players)  │
                    └────────┬────────┘
                             │ startGame()
                             ▼
                    ┌────────────────┐
                    │    Dealing     │
                    │ dealNextRound()│
                    └────────┬───────┘
                             │ FHE deal complete
                             ▼
                  ┌──────────────────────┐
           ┌─────►│     PlayerTurn       │◄────┐
           │      │  playCards/callLiar  │     │
           │      └──────────┬───────────┘     │
           │                 │ callLiar()       │
           │                 ▼                  │
           │      ┌──────────────────────┐     │
           │      │     Challenging      │     │
           │      │ publicDecrypt result │     │
           │      └──────────┬───────────┘     │
           │                 │ publishChallenge │
           │                 ▼                  │
           │      ┌──────────────────────┐     │
           │      │      Spinning        │     │
           │      │ publicDecrypt spin   │     │
           │      └──────────┬───────────┘     │
           │                 │                  │
           │         ┌───────┴────────┐         │
           │     CLICK│              BANG│        │
           │         ▼               ▼          │
           │  ┌──────────┐   ┌──────────────┐  │
           └──│  Dealing  │   │  Eliminate   │  │
              │(new round)│   │   Player     │──┘
              └──────────┘   └──────┬───────┘
                                    │ aliveCount==1
                                    ▼
                           ┌────────────────┐
                           │    GameOver    │
                           │  auto-payout   │
                           └────────────────┘
```

---

## Why FHE vs Alternatives

```
Approach         Cards Hidden  Bullet Hidden  Trustless  On-Chain
────────────────────────────────────────────────────────────────
Trusted Server       ✓              ✓            ✗          ✗
Commit-Reveal        ~              ~            ✓          ✓
ZK Proofs            ✓              ✓            ✓          ✓ (expensive)
FHE (this)           ✓              ✓            ✓          ✓ (efficient)
```
