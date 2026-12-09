// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {FHE, euint8, euint64, externalEuint8, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC2771Context} from "@openzeppelin/contracts/metatx/ERC2771Context.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import "./LiarsBarRevolver.sol";
import "./MockPriceOracle.sol";

/**
 * @title MarketBarrelGame
 * @notice 1-Minute Encrypted Market × Liar's Bar ("Market & Barrel") on Zama fhEVM.
 *
 *         - No card deck (~24 FHE ops/round instead of ~300).
 *         - Players lock BOTH encrypted direction (euint8: 0=BEAR, 1=BULL) AND
 *           encrypted wager (euint64) from their fixed $CBLUFF (ERC-7984) budget.
 *         - Players bluff publicly during the 60s candle, call LIAR!, and settle
 *           permissionlessly via Pyth/Chainlink/Oracle.
 *         - Includes pot survival power-ups: Buy Shield (300), Double Spin (250), Bribe (500).
 */
contract MarketBarrelGame is ZamaEthereumConfig, ERC2771Context {
    enum MarketState {
        WaitingForPlayers,
        Locking,
        Bluffing,
        Settling,
        Spinning,
        GameOver
    }

    struct Player {
        address addr;
        bool alive;
        uint8 characterId;
        uint8 roundsWon;
        bool hasShield;
        bool usedBribe;
        bool locked;
        bool hasClaimed;
        uint8 publicClaim; // 0=BEAR, 1=BULL
    }

    struct Game {
        MarketState state;
        uint8 round;
        uint8 playerCount;
        uint8 aliveCount;
        uint256 roundStartTime;
        uint256 roundEndTime;
        int64 startPrice;
        int64 endPrice;
        uint8 actualDir; // 0=BEAR, 1=BULL, 2=TIE
        address challenger;
        address accused;
        bytes32 pendingChallengeHandle;
        address pendingSpinner;
        bytes32 pendingSpinHandle;
        bool pendingIsDoubleSpin;
        address winner;
        uint256 entryStake;
        uint256 totalPot;
        Player[4] players;
    }

    uint256 public constant ROUND_DURATION = 60;
    uint64 public constant MAX_ROUND_BET = 250_000_000; // 250 $CBLUFF (6 decimals)
    uint64 public constant SHIELD_COST = 300_000_000;   // 300 $CBLUFF
    uint64 public constant DOUBLE_COST = 250_000_000;   // 250 $CBLUFF
    uint64 public constant BRIBE_COST  = 500_000_000;   // 500 $CBLUFF
    uint256 public constant FEE_BPS = 500;
    bytes32 public constant BTC_USD_FEED_ID = 0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43;

    IERC7984 public chips;
    LiarsBarRevolver public revolver;
    IMarketPriceOracle public oracle;
    address public treasury;
    address public owner;

    mapping(uint256 => Game) public games;
    mapping(uint256 => bytes32) public gameFeedId;
    uint256 public nextGameId;

    // gameId => round => player => encrypted direction (0=BEAR, 1=BULL)
    mapping(uint256 => mapping(uint8 => mapping(address => euint8))) private _directions;
    // gameId => round => player => encrypted wager (euint64)
    mapping(uint256 => mapping(uint8 => mapping(address => euint64))) private _wagers;

    event GameCreated(uint256 indexed gameId, address indexed host, uint256 entryStake);
    event PlayerJoined(uint256 indexed gameId, address indexed player, uint8 index);
    event RoundStarted(uint256 indexed gameId, uint8 round, int64 startPrice, uint256 endTime);
    event PredictionLocked(uint256 indexed gameId, uint8 round, address indexed player);
    event ClaimMade(uint256 indexed gameId, uint8 round, address indexed player, uint8 claimedDir);
    event LiarCalled(uint256 indexed gameId, address indexed challenger, address indexed accused);
    event MarketSettled(uint256 indexed gameId, uint8 round, int64 endPrice, uint8 actualDir);
    event ShieldBought(uint256 indexed gameId, address indexed player);
    event DoubleSpinForced(uint256 indexed gameId, address indexed by, address indexed spinner);
    event DealerBribed(uint256 indexed gameId, address indexed spinner);
    event SpinResult(uint256 indexed gameId, address indexed spinner, bool fired, bool shielded);
    event PlayerEliminated(uint256 indexed gameId, address indexed player);
    event GameOver(uint256 indexed gameId, address indexed winner);

    constructor(address _chips, address _revolver, address _oracle, address _treasury, address _trustedForwarder) ERC2771Context(_trustedForwarder) {
        chips = IERC7984(_chips);
        revolver = LiarsBarRevolver(_revolver);
        oracle = IMarketPriceOracle(_oracle);
        treasury = _treasury;
        owner = _msgSender();
    }

    function setOracle(address _oracle) external {
        require(_msgSender() == owner, "Only owner");
        oracle = IMarketPriceOracle(_oracle);
    }

    // ─── Lobby ────────────────────────────────────────────────────────────

    function createGame(uint8 characterId, uint256 entryStake) external returns (uint256 gameId) {
        return _createGame(characterId, entryStake, BTC_USD_FEED_ID);
    }

    function createGameWithFeed(uint8 characterId, uint256 entryStake, bytes32 feedId) external returns (uint256 gameId) {
        require(feedId != bytes32(0), "Invalid feed");
        return _createGame(characterId, entryStake, feedId);
    }

    function _createGame(uint8 characterId, uint256 entryStake, bytes32 feedId) internal returns (uint256 gameId) {
        gameId = nextGameId++;
        gameFeedId[gameId] = feedId;
        Game storage g = games[gameId];
        g.state = MarketState.WaitingForPlayers;
        g.players[0].addr = _msgSender();
        g.players[0].alive = true;
        g.players[0].characterId = characterId;
        g.playerCount = 1;
        g.aliveCount = 1;
        g.entryStake = entryStake;

        if (entryStake > 0) {
            euint64 stakeEnc = FHE.asEuint64(uint64(entryStake));
            FHE.allowTransient(stakeEnc, address(chips));
            chips.confidentialTransferFrom(_msgSender(), address(this), stakeEnc);
            g.totalPot += entryStake;
        }
        revolver.initRevolver(gameId, _msgSender());
        emit GameCreated(gameId, _msgSender(), entryStake);
        emit PlayerJoined(gameId, _msgSender(), 0);
    }

    function getGameFeed(uint256 gameId) external view returns (bytes32) {
        bytes32 f = gameFeedId[gameId];
        return f == bytes32(0) ? BTC_USD_FEED_ID : f;
    }

    function joinGame(uint256 gameId, uint8 characterId) external {
        Game storage g = games[gameId];
        require(g.state == MarketState.WaitingForPlayers, "Not waiting");
        require(g.playerCount < 4, "Full");
        for (uint8 i = 0; i < g.playerCount; i++) {
            require(g.players[i].addr != _msgSender(), "Already joined");
        }
        uint8 idx = g.playerCount;
        g.players[idx].addr = _msgSender();
        g.players[idx].alive = true;
        g.players[idx].characterId = characterId;
        g.playerCount++;
        g.aliveCount++;

        if (g.entryStake > 0) {
            euint64 stakeEnc = FHE.asEuint64(uint64(g.entryStake));
            FHE.allowTransient(stakeEnc, address(chips));
            chips.confidentialTransferFrom(_msgSender(), address(this), stakeEnc);
            g.totalPot += g.entryStake;
        }
        revolver.initRevolver(gameId, _msgSender());
        emit PlayerJoined(gameId, _msgSender(), idx);
    }

    function startGame(uint256 gameId, bytes[] calldata priceUpdate) external payable {
        Game storage g = games[gameId];
        require(g.state == MarketState.WaitingForPlayers, "Not waiting");
        require(g.playerCount >= 2, "Need 2+ players");
        require(_msgSender() == g.players[0].addr, "Only host");
        _startRound(gameId, priceUpdate);
    }

    // ─── Round Actions ────────────────────────────────────────────────────

    /**
     * @notice Lock BOTH encrypted direction (0=BEAR, 1=BULL) and encrypted wager (capped at MAX_ROUND_BET).
     */
    function lockPrediction(
        uint256 gameId,
        externalEuint8 encDirection,
        externalEuint64 encAmount,
        bytes calldata inputProof
    ) external {
        Game storage g = games[gameId];
        require(g.state == MarketState.Locking || g.state == MarketState.Bluffing, "Not locking");
        require(block.timestamp < g.roundEndTime, "Round closed");
        uint8 idx = _playerIndex(gameId, _msgSender());
        require(g.players[idx].alive && !g.players[idx].locked, "Cannot lock");

        euint8 dir = FHE.fromExternal(encDirection, inputProof);
        euint64 rawAmt = FHE.fromExternal(encAmount, inputProof);
        euint64 cappedAmt = FHE.min(rawAmt, FHE.asEuint64(MAX_ROUND_BET));

        FHE.allowThis(dir);
        FHE.allow(dir, _msgSender());
        FHE.allowThis(cappedAmt);
        FHE.allow(cappedAmt, _msgSender());

        // Pull encrypted wager from player's fixed $CBLUFF budget
        FHE.allowTransient(cappedAmt, address(chips));
        chips.confidentialTransferFrom(_msgSender(), address(this), cappedAmt);

        _directions[gameId][g.round][_msgSender()] = dir;
        _wagers[gameId][g.round][_msgSender()] = cappedAmt;
        g.players[idx].locked = true;

        emit PredictionLocked(gameId, g.round, _msgSender());

        // Transition to Bluffing once all alive players have locked
        if (_allAliveLocked(g)) {
            g.state = MarketState.Bluffing;
        }
    }

    function makeClaim(uint256 gameId, uint8 claimedDir) external {
        Game storage g = games[gameId];
        require(g.state == MarketState.Locking || g.state == MarketState.Bluffing, "Not bluffing");
        require(claimedDir <= 1, "Invalid dir");
        uint8 idx = _playerIndex(gameId, _msgSender());
        require(g.players[idx].alive && g.players[idx].locked, "Lock first");

        g.players[idx].hasClaimed = true;
        g.players[idx].publicClaim = claimedDir;
        g.state = MarketState.Bluffing;
        emit ClaimMade(gameId, g.round, _msgSender(), claimedDir);
    }

    function callLiar(uint256 gameId, address accused) external {
        Game storage g = games[gameId];
        require(g.state == MarketState.Bluffing, "Not bluffing");
        require(block.timestamp < g.roundEndTime, "Round closed");
        require(g.challenger == address(0), "Already challenged");
        require(_msgSender() != accused, "Cannot challenge self");

        uint8 accIdx = _playerIndex(gameId, _msgSender());
        uint8 targetIdx = _playerIndex(gameId, accused);
        require(g.players[accIdx].alive && g.players[targetIdx].alive, "Not alive");
        require(g.players[targetIdx].hasClaimed, "No claim made");

        g.challenger = _msgSender();
        g.accused = accused;
        emit LiarCalled(gameId, _msgSender(), accused);
    }

    // ─── Settlement & KMS Resolution ──────────────────────────────────────

    /**
     * @notice Permissionless 60s candle settlement. Marks challenged player's direction
     *         (or first alive player if no challenge) publicly decryptable.
     */
    function settleMarketRound(uint256 gameId, bytes[] calldata priceUpdate) external payable {
        Game storage g = games[gameId];
        require(g.state == MarketState.Locking || g.state == MarketState.Bluffing, "Cannot settle");
        require(block.timestamp >= g.roundEndTime, "Candle not closed");

        bytes32 feed = gameFeedId[gameId] == bytes32(0) ? BTC_USD_FEED_ID : gameFeedId[gameId];
        int64 endPrice = oracle.getLatestPrice{value: msg.value}(feed, priceUpdate);
        g.endPrice = endPrice;
        g.actualDir = endPrice > g.startPrice ? 1 : (endPrice < g.startPrice ? 0 : 2);
        emit MarketSettled(gameId, g.round, endPrice, g.actualDir);

        if (g.challenger != address(0)) {
            g.state = MarketState.Settling;
            euint8 accusedDir = _directions[gameId][g.round][g.accused];
            FHE.makePubliclyDecryptable(accusedDir);
            g.pendingChallengeHandle = FHE.toBytes32(accusedDir);
        } else {
            // No challenge: accused-less round -> move straight to next round reusing endPrice
            _startRoundWithPrice(gameId, endPrice);
        }
    }

    function publishMarketResult(
        uint256 gameId,
        bytes calldata abiEncodedClearValues,
        bytes calldata decryptionProof
    ) external {
        Game storage g = games[gameId];
        require(g.state == MarketState.Settling, "Not settling");
        require(_isParticipant(gameId, _msgSender()), "Not participant");

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = g.pendingChallengeHandle;
        FHE.checkSignatures(handles, abiEncodedClearValues, decryptionProof);
        uint8 actualBetDir = abi.decode(abiEncodedClearValues, (uint8));

        uint8 accusedIdx = _playerIndex(gameId, g.accused);
        bool toldTruth = (actualBetDir == g.players[accusedIdx].publicClaim);
        bool calledMarketRight = (g.actualDir == 2 || actualBetDir == g.actualDir);

        // If accused told the truth AND predicted the market right -> challenger spins; else accused spins
        if (toldTruth && calledMarketRight) {
            g.pendingSpinner = g.challenger;
            g.players[accusedIdx].roundsWon++;
        } else {
            g.pendingSpinner = g.accused;
            uint8 chalIdx = _playerIndex(gameId, g.challenger);
            g.players[chalIdx].roundsWon++;
        }

        // Refund/reward encrypted wager (2x on win, 0 on loss — simplified confidential transfer for winner)
        if (toldTruth && calledMarketRight) {
            euint64 wager = _wagers[gameId][g.round][g.accused];
            euint64 reward = FHE.add(wager, wager);
            FHE.allowTransient(reward, address(chips));
            chips.confidentialTransfer(g.accused, reward);
        }

        g.pendingChallengeHandle = bytes32(0);
        g.state = MarketState.Spinning;
        g.pendingIsDoubleSpin = false;
        g.pendingSpinHandle = revolver.beginSpin(gameId, g.pendingSpinner);
    }

    // ─── Pot Survival Power-Ups ($CBLUFF) ─────────────────────────────────

    function buyShield(uint256 gameId) external {
        Game storage g = games[gameId];
        require(g.state == MarketState.Locking || g.state == MarketState.Bluffing || g.state == MarketState.Spinning, "Wrong state");
        uint8 idx = _playerIndex(gameId, _msgSender());
        require(g.players[idx].alive && !g.players[idx].hasShield, "Cannot buy shield");

        euint64 cost = FHE.asEuint64(SHIELD_COST);
        FHE.allowTransient(cost, address(chips));
        chips.confidentialTransferFrom(_msgSender(), address(this), cost);
        g.totalPot += SHIELD_COST;
        g.players[idx].hasShield = true;
        emit ShieldBought(gameId, _msgSender());
    }

    function forceDoubleSpin(uint256 gameId) external {
        Game storage g = games[gameId];
        require(g.state == MarketState.Spinning, "Not spinning");
        require(_msgSender() != g.pendingSpinner && _isParticipant(gameId, _msgSender()), "Invalid caller");
        require(!g.pendingIsDoubleSpin, "Already double spin");

        euint64 cost = FHE.asEuint64(DOUBLE_COST);
        FHE.allowTransient(cost, address(chips));
        chips.confidentialTransferFrom(_msgSender(), address(this), cost);
        g.totalPot += DOUBLE_COST;
        g.pendingIsDoubleSpin = true;
        g.pendingSpinHandle = revolver.beginDoubleSpin(gameId, g.pendingSpinner);
        emit DoubleSpinForced(gameId, _msgSender(), g.pendingSpinner);
    }

    function bribeDealer(uint256 gameId, bytes[] calldata priceUpdate) external payable {
        Game storage g = games[gameId];
        require(g.state == MarketState.Spinning && _msgSender() == g.pendingSpinner, "Not spinner");
        uint8 idx = _playerIndex(gameId, _msgSender());
        require(!g.players[idx].usedBribe, "Already bribed");

        euint64 cost = FHE.asEuint64(BRIBE_COST);
        FHE.allowTransient(cost, address(chips));
        chips.confidentialTransferFrom(_msgSender(), address(this), cost);
        g.totalPot += BRIBE_COST;
        g.players[idx].usedBribe = true;
        emit DealerBribed(gameId, _msgSender());
        _startRound(gameId, priceUpdate);
    }

    function publishSpinResult(
        uint256 gameId,
        bytes calldata abiEncodedClearValues,
        bytes calldata decryptionProof,
        bytes[] calldata priceUpdate
    ) external payable {
        Game storage g = games[gameId];
        require(g.state == MarketState.Spinning, "Not spinning");
        require(_isParticipant(gameId, _msgSender()), "Not participant");

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = g.pendingSpinHandle;
        FHE.checkSignatures(handles, abiEncodedClearValues, decryptionProof);
        bool fired = abi.decode(abiEncodedClearValues, (bool));

        address spinner = g.pendingSpinner;
        uint8 sIdx = _playerIndex(gameId, spinner);

        if (fired && g.players[sIdx].hasShield) {
            // Shield absorbs the BANG!
            g.players[sIdx].hasShield = false;
            emit SpinResult(gameId, spinner, true, true);
            _startRound(gameId, priceUpdate);
            return;
        }

        emit SpinResult(gameId, spinner, fired, false);
        if (fired) {
            _eliminatePlayer(gameId, spinner, priceUpdate);
        } else if (g.pendingIsDoubleSpin && revolver.getPendingDoubleHandle(gameId) != bytes32(0)) {
            g.pendingIsDoubleSpin = false;
            g.pendingSpinHandle = revolver.getPendingDoubleHandle(gameId);
        } else {
            _startRound(gameId, priceUpdate);
        }
    }

    // ─── Internal ─────────────────────────────────────────────────────────

    function _startRound(uint256 gameId, bytes[] calldata priceUpdate) internal {
        bytes32 feed = gameFeedId[gameId] == bytes32(0) ? BTC_USD_FEED_ID : gameFeedId[gameId];
        int64 price = oracle.getLatestPrice{value: msg.value}(feed, priceUpdate);
        _startRoundWithPrice(gameId, price);
    }

    function _startRoundWithPrice(uint256 gameId, int64 startPrice) internal {
        Game storage g = games[gameId];
        g.round++;
        g.roundStartTime = block.timestamp;
        g.roundEndTime = block.timestamp + ROUND_DURATION;
        g.startPrice = startPrice;
        g.endPrice = 0;
        g.actualDir = 0;
        g.challenger = address(0);
        g.accused = address(0);
        g.pendingChallengeHandle = bytes32(0);
        g.pendingSpinner = address(0);
        g.pendingSpinHandle = bytes32(0);
        g.pendingIsDoubleSpin = false;
        for (uint8 i = 0; i < g.playerCount; i++) {
            g.players[i].locked = false;
            g.players[i].hasClaimed = false;
        }
        g.state = MarketState.Locking;
        emit RoundStarted(gameId, g.round, g.startPrice, g.roundEndTime);
    }

    function _eliminatePlayer(uint256 gameId, address player, bytes[] calldata priceUpdate) internal {
        Game storage g = games[gameId];
        uint8 idx = _playerIndex(gameId, player);
        g.players[idx].alive = false;
        g.aliveCount--;
        emit PlayerEliminated(gameId, player);

        if (g.aliveCount == 1) {
            for (uint8 i = 0; i < g.playerCount; i++) {
                if (g.players[i].alive) {
                    g.winner = g.players[i].addr;
                    g.state = MarketState.GameOver;
                    if (g.totalPot > 0) {
                        uint256 fee = (g.totalPot * FEE_BPS) / 10000;
                        uint256 payout = g.totalPot - fee;
                        euint64 feeEnc = FHE.asEuint64(uint64(fee));
                        euint64 winEnc = FHE.asEuint64(uint64(payout));
                        FHE.allowTransient(feeEnc, address(chips));
                        FHE.allowTransient(winEnc, address(chips));
                        chips.confidentialTransfer(treasury, feeEnc);
                        chips.confidentialTransfer(g.winner, winEnc);
                    }
                    emit GameOver(gameId, g.winner);
                    return;
                }
            }
        } else {
            _startRound(gameId, priceUpdate);
        }
    }

    function _allAliveLocked(Game storage g) internal view returns (bool) {
        for (uint8 i = 0; i < g.playerCount; i++) {
            if (g.players[i].alive && !g.players[i].locked) return false;
        }
        return true;
    }

    function _playerIndex(uint256 gameId, address player) internal view returns (uint8) {
        for (uint8 i = 0; i < games[gameId].playerCount; i++) {
            if (games[gameId].players[i].addr == player) return i;
        }
        revert("Player not found");
    }

    function _isParticipant(uint256 gameId, address addr) internal view returns (bool) {
        for (uint8 i = 0; i < games[gameId].playerCount; i++) {
            if (games[gameId].players[i].addr == addr) return true;
        }
        return false;
    }

    // ─── Views ────────────────────────────────────────────────────────────

    function getGameSummary(uint256 gameId) external view returns (
        MarketState state, uint8 round, uint8 playerCount, uint8 aliveCount,
        int64 startPrice, int64 endPrice, uint256 roundEndTime,
        address challenger, address accused, address pendingSpinner, address winner
    ) {
        Game storage g = games[gameId];
        return (g.state, g.round, g.playerCount, g.aliveCount, g.startPrice, g.endPrice, g.roundEndTime, g.challenger, g.accused, g.pendingSpinner, g.winner);
    }

    function getPlayer(uint256 gameId, uint8 idx) external view returns (
        address addr, bool alive, uint8 characterId, uint8 roundsWon,
        bool hasShield, bool usedBribe, bool locked, bool hasClaimed, uint8 publicClaim
    ) {
        Player storage p = games[gameId].players[idx];
        return (p.addr, p.alive, p.characterId, p.roundsWon, p.hasShield, p.usedBribe, p.locked, p.hasClaimed, p.publicClaim);
    }

    function getPendingChallengeHandle(uint256 gameId) external view returns (bytes32) {
        return games[gameId].pendingChallengeHandle;
    }

    function getPendingSpinHandle(uint256 gameId) external view returns (bytes32) {
        return games[gameId].pendingSpinHandle;
    }
}
