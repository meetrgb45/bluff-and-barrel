# Bluff and Barrel — Architecture

## System Overview

```
┌─────────────────────────────────────────────────────────────┐
│                        BROWSER                               │
│                                                              │
│  React + wagmi + @zama-fhe/react-sdk + @zama-fhe/sdk/viem    │
│  ┌──────────┐  ┌──────────┐  ┌──────────────┐  ┌──────────┐│
│  │  Lobby   │  │GameRoom  │  │MarketGameRoom│  │  Spin    ││
│  │+$CBLUFF  │  │+BTCWidget│  │(/market)     │  │Animation ││
│  └────┬─────┘  └────┬─────┘  └──────┬───────┘  └────┬─────┘│
│       │              │              │              │          │
│  ┌────▼──────────────▼──────────────▼──────────────▼─────┐  │
│  │         useActivePlayer (Wallet OR Guest Mode)        │  │
│  │  Wallet: wagmi writeContract  │ Guest: EIP-712 sign   │  │
│  └────┬──────────────────────────┴──────────┬────────────┘  │
│       │                                     │               │
│  ┌────▼─────────────────────────────────────▼────────────┐  │
│  │          @zama-fhe/react-sdk + @zama-fhe/sdk           │  │
│  │  decryptValues (hand)     │  decryptPublicValues       │  │
│  │  (wagmi OR guest viem)    │  (challenge + spin)        │  │
│  └────┬──────────────────────┴──────────────┬────────────┘  │
└───────┼─────────────────────────────────────┼────────────────┘
        │                                     │
        ├──────────────────┐                  │ POST /relay/forward
        ▼                  ▼                  ▼
┌──────────────┐  ┌──────────────────┐  ┌─────────────────────┐  ┌──────────┐
│  Eth Sepolia │◄─┤ BluffForwarder   │◄─┤ ws-server (Node.js) │  │PythHermes│
│  (contracts) │  │ (ERC2771Forward) │  │ WS + Bots + Relayer │  │(BTC/USD  │
└──────┬───────┘  └──────────────────┘  └─────────────────────┘  │  VAA)    │
       │                                                         └──────────┘
       ▼
┌──────────────┐
│  Zama KMS    │
│ (decrypt +   │
│  proofs)     │
└──────────────┘
```

---

## Contract Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│                   BluffForwarder (ERC2771Forwarder)                │
│  - Verifies EIP-712 ForwardRequests from 0-ETH Guest players       │
│  - Appends real guest address for ERC2771Context._msgSender()      │
└───┬──────────────────┬──────────────────┬──────────────────┬───────┘
    │                  │                  │                  │
    ▼                  ▼                  ▼                  ▼
┌──────────────┐ ┌──────────────┐ ┌──────────────┐ ┌──────────────────┐
│LiarsBarGame  │ │LiarsBarDevil │ │LiarsBarChaos │ │MarketBarrelGame  │
│  (Basic)     │ │Game          │ │Game          │ │ (1-Min Market)   │
│ + $CBLUFF    │ │ + MultiSpin  │ │ + Targeting  │ │ + euint8/euint64 │
│ + ERC2771    │ │ + ERC2771    │ │ + ERC2771    │ │ + ERC2771 + Pyth │
└──────┬───────┘ └──────┬───────┘ └──────┬───────┘ └────────┬─────────┘
       │                │                │                  │
       ▼                ▼                ▼                  ▼
┌──────────────┐ ┌──────────────┐ ┌──────────────┐ ┌──────────────────┐
│LiarsBarDeck  │ │LiarsBarDevil │ │LiarsBarChaos │ │CBluffChips       │
│ 20 cards:    │ │Deck          │ │Deck          │ │(ERC-7984+ERC2771)│
│ 6A+6K+6Q+2J  │ │ 5T+1D+6+6+2J │ │ 5K+5Q+1M+1C  │ │+ PythPriceOracle │
└──────┬───────┘ └──────┬───────┘ └──────┬───────┘ └────────┬─────────┘
       └────────────────┴────────────────┴──────────────────┘
                                   │
                                   ▼
                     ┌──────────────────────────┐
                     │     LiarsBarRevolver     │
                     │ Per-player euint8 bullet │
                     │ Shared by all 4 modes    │
                     └──────────────────────────┘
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

## Guest / No-Wallet Mode Flow (ERC-2771 + FHE)

Players without MetaMask or Sepolia ETH use an ephemeral browser keypair (`localStorage`) + ERC-2771 meta-transactions:

```
Browser (0 ETH Guest Key)          ws-server Relayer              BluffForwarder (Sepolia)        Game / CBluffChips
─────────────────────────          ─────────────────              ────────────────────────        ──────────────────
1. Sign EIP-712 ForwardRequest
   (to, data, nonce, deadline) ──► 2. POST /relay/forward
                                      verify() + pay gas ───────► 3. execute(request) ──────────► 4. _msgSender() = guestAddr
                                                                                                     FHE.allow(card, guestAddr)
5. getGuestZamaSDK(publicClient)
   - @zama-fhe/sdk/viem
   - signs KMS re-encrypt EIP-712
     with local guest keypair  ──► Zama Relayer / KMS returns plaintext hand & encrypted inputs
```

- **Zero popups**: All EIP-712 signatures (both `ForwardRequest` and Zama KMS decryption) are signed silently by the local `viem` account.
- **Same security**: Contracts verify the guest's signature on-chain via `ERC2771Forwarder` and never trust `ws-server` for card values, stakes, or turns.
- **Dealing gas split**: `startGame()` only initializes the round pool (`~250k gas`), and `dealNextPlayer()` deals each alive player 1-by-1 so neither Wallet nor Guest/Relayer transactions hit gas spikes.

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
