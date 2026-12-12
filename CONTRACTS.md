# Contracts — Bluff and Barrel (Zama fhEVM)

## Deployed on Ethereum Sepolia

```
BluffForwarder:        0x8B67356514b9E7BCF5af3EEb67950C37E3DA411a
Revolver:              0xdd6acC18886D8c68BCdfB79148313A8Ca66C15d3
CBluffChips (ERC7984): 0x4f0Be815D6D70247E167b3f2D7dA1cfC3713da8C
Basic Game:            0xBC6a9fF890839424D7e93154d6E7a9340BeB6232
Basic Deck:            0xa75D02cd8596c82b47Acf573bBA2F271B2735D63
Devil Game:            0x9b8eC5d4d603fa7AEB1D50B7b074064c2Cd0DE39
Devil Deck:            0x37D87D357f951d919F12484c897c19dbbB5F826a
Chaos Game:            0xBdd750d59947819b923163AE43722978A264414d
Chaos Deck:            0x44be7D331d13FB46129bd263225Dfd9Da31A9410
USDC:                  0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238
BTC 1 Min Market:      0xBFf04e54F32A03e7ec1e0778ccEF1E66223c1A18
ChainlinkOracle:       0x15457866E69dA0e68B84082584eFb60eeb0A20f5
MarketBarrelGame:      0x723A0DD66c6C1640bdb81578A567b2eD67C0298F
```

---

## Frontend SDK

| Operation | Hook | SDK Call |
|-----------|------|----------|
| Decrypt own hand (Wallet) | `useMyHand` | `sdk.decryption.decryptValues([{encryptedValue, contractAddress}])` |
| Decrypt own hand (Guest) | `useMyHand` | `getGuestZamaSDK(publicClient)` (`@zama-fhe/sdk/viem`) |
| Resolve challenge | `useChallenge` | `useDecryptPublicValues().mutateAsync([handle])` |
| Resolve spin | `useSpin` | `useDecryptPublicValues().mutateAsync([handle])` |
| Encrypt bet / wager | `MarketGameRoom` / `GameRoom` | `activeSdk.encrypt({ values, contractAddress, userAddress })` |

All from `@zama-fhe/react-sdk` + `@zama-fhe/sdk`. `ZamaProvider` in `App.tsx` handles wallet init, while `guestWallet.ts` handles `@zama-fhe/sdk/viem` for Guest Mode.

---

## Gasless Guest Mode (`BluffForwarder` / ERC-2771)

- **`BluffForwarder.sol`**: OpenZeppelin `ERC2771Forwarder("BluffAndBarrel")`. Verifies EIP-712 `ForwardRequest` signatures from 0-ETH guest accounts and forwards calls with the real guest address appended to calldata.
- **`ERC2771Context` contracts**: `CBluffChips`, `LiarsBarGame`, `LiarsBarDevilGame`, `LiarsBarChaosGame`, and `MarketBarrelGame` all inherit `ERC2771Context(trustedForwarder)` and use `_msgSender()` everywhere instead of `msg.sender`.
- **Market & Barrel + `$CBLUFF` in Guest Mode**: Guests can claim `+1,000 $CBLUFF` from the faucet, authorize operators (`setOperator`), and play `MarketBarrelGame` (`createGame`, `joinGame`, `startGame`, `lockPrediction`, `settleRound`, `buyShield`, `forceDoubleSpin`, `bribeDealer`) without Sepolia ETH. Note: `USDC` stakes remain Wallet-only since Circle's Sepolia USDC contract is not ERC-2771 aware.

---

## Contract Functions

### All Game Modes

```solidity
createGame(characterId, stakeAmount) → gameId
joinGame(gameId, characterId)
startGame(gameId)                    // host only, 2–4 players
dealNextPlayer(gameId)               // any participant can call; host drives 1× per alive player via useAutoAction
                                     // if host is eliminated, first alive player takes over
playCards(gameId, cardIndices[])     // Basic + Devil
playCard(gameId, cardIndex)          // Chaos only (single card)
callLiar(gameId)
forceTimeout(gameId)

// Zama 3-step: publicDecrypt off-chain → submit proof on-chain
publishChallengeResult(gameId, allValid, abiEncoded, proof)
publishSpinResult(gameId, fired, abiEncoded, proof)  // requires _isParticipant (CRIT-1 fixed)

// Views:
getGameState(gameId)             → (state, round, targetCard, currentTurnIndex, aliveCount, winner)
getPlayer(gameId, i)             → (addr, alive, points, usedExecute, usedDoubleSpin, characterId)
getLastClaim(gameId)             → (claimant, count)
getPendingSpinner(gameId)        → address
getPendingChallengeHandle(gameId) → bytes32
getPendingSpinHandle(gameId)     → bytes32
getRevealHandles(gameId)         → bytes32[]   // set by callLiar for client-side card reveal
getTurnDeadline(gameId)          → uint256
getStakeAmount(gameId)           → uint256
```

### Devil Mode Extra
```solidity
triggerMultiSpin(gameId)            // call after publishChallengeResult if Devil card detected
getPendingSpinners(gameId)          → address[]
getMultiSpinHandle(gameId, player)  → bytes32
// publishSpinResult handles both Spinning and MultiSpinning states
```

### Chaos Mode Extra
```solidity
publishCardReveal(gameId, cardValue, abiEncoded, proof)  // single uint8 — determines routing
chooseTarget(gameId, target)
chooseTargetMulti(gameId, target)
getShooter(gameId)             → address
getMultiShooters(gameId)       → address[]
getPendingRevealHandle(gameId) → bytes32
```

### BTC 1 Min Market (beta)
```solidity
// Oracle
startRound(startPrice)
finalizeRound(roundId, endPrice)

// Player
placeBet(roundId, encHandle, inputProof)   // direction encrypted as euint8 (0=DOWN, 1=UP)
requestClaim(roundId)                      // makePubliclyDecryptable on direction
claimWithProof(roundId, plainDir, kmsProof) // FHE.checkSignatures → pay out points if correct

// Admin
addPoints(user, amount)                    // owner only — grant test points

// Views
getCurrentRound()      → uint256
getRoundState(roundId) → (started, startTime, endTime, startPrice, endPrice, finalized, result, betCount)
getBet(roundId, user)  → (exists, points, claimed, claimOpen)
getBetHandle(roundId, user) → bytes32
getPoints(user)        → uint256
getTimeRemaining(roundId) → uint256
```

---

## Revolver Mechanic

The bullet position is set **once per player at `startGame`** via `FHE.randEuint8()` bounded to chambers 1–6. It is never changed or reset.

Each time a player spins, their `chamberPointer` increments by 1 and `FHE.eq(bulletPosition, chamberPointer)` is computed — producing an encrypted `ebool`. The pointer persists across all rounds of the game:

```
Round 1 spin → checks chamber 1
Round 2 spin → checks chamber 2
Round 3 spin → checks chamber 3
...
Round 6 spin → checks chamber 6 → guaranteed BANG (if bullet not found earlier)
```

This creates escalating tension: every spin a player survives narrows the window. Survive 5 spins across the whole game — the 6th is guaranteed elimination.

---

## Deck Compositions

| Deck | Composition | Hand Size |
|------|------------|-----------|
| Basic | 6A + 6K + 6Q + 2J | 5 |
| Devil | 5A + 6K + 6Q + 2J + 1Devil | 5 |
| Chaos | 5K + 5Q + 1Master + 1Chaos | 3 |

Card values: `0=Ace/King, 1=King/Queen, 2=Queen/Master, 3=Joker/Chaos, 4=Devil`

---

## Dealing Architecture (HCU-split)

Each deal is split across separate transactions to stay well within the Zama Sepolia HCU limit (20M per tx) and keep `startGame()` gas low:

```
startGame()          → deck.initDeal(rid, players)    — initializes pool only (~250k gas)
dealNextPlayer() ×N  → deck.dealNextPlayer(rid)       — deals each alive player 1-by-1 (~75 ops each)
```

`dealNextPlayer` requires `_isParticipant` — any alive player can call it. `useAutoAction` in the frontend assigns the role to the **first alive player** (falls back from player[0] if the host was eliminated).

Note: `rid = gameId * 100 + round` — collision risk at round 100+, not reachable in normal play.

---

## FHE Operations Per Game (~4 rounds)

| Operation | FHE Ops | Where |
|-----------|---------|-------|
| Deal 5 cards (per player per round) | ~75 | on-chain |
| Challenge verify (3 cards) | ~30 | on-chain |
| Card reveal (3 cards, makePubliclyDecryptable) | ~3 | on-chain |
| Spin | ~3 | on-chain |
| Hand decrypt | ~5 | off-chain (userDecrypt via Zama relayer) |
| **Total per game (~4 rounds × 4 players)** | ~1,500 | |

---

## Game States

```
WaitingForPlayers → Dealing → PlayerTurn → Challenging → Spinning → (back to Dealing)
                                                                    → GameOver
```

Devil extra states: `MultiSpinning`
Chaos extra states: `Targeting`, `MultiTargeting`, `Shooting`

---

## Security Notes

| ID | Status | Description |
|----|--------|-------------|
| CRIT-1 | ✅ Fixed | `publishSpinResult` now requires `_isParticipant` in all 3 modes |
| CRIT-3 | ✅ Fixed | Chaos verdict corrected — `accuser` shoots when accused was honest |
| CRIT-4 | ✅ Already fixed | DevilGame both branches clear handle and advance state |
| CRIT-2 | ✅ Fixed | `playerCount` stored at `startGame`, payout uses actual player count |

