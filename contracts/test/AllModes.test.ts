import { FhevmType } from "@fhevm/hardhat-plugin";
import { expect } from "chai";
import { ethers } from "hardhat";
import * as hre from "hardhat";

const ETH_USD_FEED_ID = "0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace";

describe("All Game Modes (Offline FHEVM Verification)", function () {
  before(function () {
    if (!hre.fhevm.isMock) {
      this.skip();
    }
  });

  it("Devil Mode: create, deal 2 players, decrypt hands, play, callLiar, and resolve challenge", async function () {
    const [p1, p2, treasury] = await ethers.getSigners();

    const Forwarder = await ethers.getContractFactory("BluffForwarder");
    const forwarder = await Forwarder.deploy();
    const fwdAddr = await forwarder.getAddress();

    const Revolver = await ethers.getContractFactory("LiarsBarRevolver");
    const revolver = await Revolver.deploy(ethers.ZeroAddress);

    const DevilDeck = await ethers.getContractFactory("LiarsBarDevilDeck");
    const devilDeck = await DevilDeck.deploy(ethers.ZeroAddress);

    const DevilGame = await ethers.getContractFactory("LiarsBarDevilGame");
    const devilGame = await DevilGame.deploy(
      await devilDeck.getAddress(),
      await revolver.getAddress(),
      ethers.ZeroAddress,
      treasury.address,
      fwdAddr,
    );
    const gameAddr = await devilGame.getAddress();
    await devilDeck.setGameContract(gameAddr);
    await revolver.addGameContract(gameAddr);

    await devilGame.connect(p1).createGame(0, 0);
    await devilGame.connect(p2).joinGame(0, 1);
    await devilGame.connect(p1).startGame(0);
    await devilGame.connect(p1).dealNextPlayer(0);
    await devilGame.connect(p1).dealNextPlayer(0);

    const [stateAfterDeal, roundAfterDeal, , turnIdxAfterDeal] = await devilGame.getGameState(0);
    expect(Number(stateAfterDeal)).to.equal(2); // PlayerTurn

    const rid = 0n * 100n + BigInt(roundAfterDeal);
    const handles = await devilDeck.getHandHashes(rid, p1.address);
    const card0 = await hre.fhevm.userDecryptEuint(
      FhevmType.euint8,
      handles[0],
      await devilDeck.getAddress(),
      p1,
    );
    expect(Number(card0)).to.be.gte(0).and.lte(4);

    // Current turn player plays card 0, other player calls LIAR
    const turnIdx = Number(turnIdxAfterDeal);
    const firstPlayer = turnIdx === 0 ? p1 : p2;
    const secondPlayer = turnIdx === 0 ? p2 : p1;

    await devilGame.connect(firstPlayer).playCards(0, [0]);
    await devilGame.connect(secondPlayer).callLiar(0);

    const challengeHandle = await devilGame.getPendingChallengeHandle(0);
    const dec = await hre.fhevm.publicDecrypt([challengeHandle]);
    const allValid = Boolean(dec.clearValues[challengeHandle]);

    await devilGame.connect(secondPlayer).publishChallengeResult(
      0,
      allValid,
      dec.abiEncodedClearValues,
      dec.decryptionProof,
    );

    const [stateAfterChallenge] = await devilGame.getGameState(0);
    // Spinning (4) or MultiSpinning (5)
    expect([4, 5]).to.include(Number(stateAfterChallenge));
  });

  it("Chaos Mode: create, deal 2 players, decrypt 3 cards, playCard, callLiar, and reveal + challenge", async function () {
    const [p1, p2, treasury] = await ethers.getSigners();

    const Forwarder = await ethers.getContractFactory("BluffForwarder");
    const forwarder = await Forwarder.deploy();
    const fwdAddr = await forwarder.getAddress();

    const Revolver = await ethers.getContractFactory("LiarsBarRevolver");
    const revolver = await Revolver.deploy(ethers.ZeroAddress);

    const ChaosDeck = await ethers.getContractFactory("LiarsBarChaosDeck");
    const chaosDeck = await ChaosDeck.deploy(ethers.ZeroAddress);

    const ChaosGame = await ethers.getContractFactory("LiarsBarChaosGame");
    const chaosGame = await ChaosGame.deploy(
      await chaosDeck.getAddress(),
      await revolver.getAddress(),
      ethers.ZeroAddress,
      treasury.address,
      fwdAddr,
    );
    const gameAddr = await chaosGame.getAddress();
    await chaosDeck.setGameContract(gameAddr);
    await revolver.addGameContract(gameAddr);

    await chaosGame.connect(p1).createGame(0, 0);
    await chaosGame.connect(p2).joinGame(0, 1);
    await chaosGame.connect(p1).startGame(0);
    await chaosGame.connect(p1).dealNextPlayer(0);
    await chaosGame.connect(p1).dealNextPlayer(0);

    const [stateAfterDeal, roundAfterDeal, , turnIdxAfterDeal] = await chaosGame.getGameState(0);
    expect(Number(stateAfterDeal)).to.equal(2); // PlayerTurn

    const rid = 0n * 100n + BigInt(roundAfterDeal);
    const handles = await chaosDeck.getHandHashes(rid, p1.address);
    expect(handles.length).to.equal(3);
    const card0 = await hre.fhevm.userDecryptEuint(
      FhevmType.euint8,
      handles[0],
      await chaosDeck.getAddress(),
      p1,
    );
    expect(Number(card0)).to.be.gte(0).and.lte(3);

    const turnIdx = Number(turnIdxAfterDeal);
    const firstPlayer = turnIdx === 0 ? p1 : p2;
    const secondPlayer = turnIdx === 0 ? p2 : p1;

    await chaosGame.connect(firstPlayer).playCard(0, 0);
    await chaosGame.connect(secondPlayer).callLiar(0);

    const revealHandle = await chaosGame.getPendingRevealHandle(0);
    const revDec = await hre.fhevm.publicDecrypt([revealHandle]);
    const cardVal = Number(revDec.clearValues[revealHandle]);
    await chaosGame.connect(secondPlayer).publishCardReveal(
      0,
      cardVal,
      revDec.abiEncodedClearValues,
      revDec.decryptionProof,
    );

    const challengeHandle = await chaosGame.getPendingChallengeHandle(0);
    const chDec = await hre.fhevm.publicDecrypt([challengeHandle]);
    const allValid = Boolean(chDec.clearValues[challengeHandle]);
    await chaosGame.connect(secondPlayer).publishChallengeResult(
      0,
      allValid,
      chDec.abiEncodedClearValues,
      chDec.decryptionProof,
    );

    const [stateAfterChallenge] = await chaosGame.getGameState(0);
    // Targeting (4) or MultiTargeting (5)
    expect([4, 5]).to.include(Number(stateAfterChallenge));
  });

  it("Market & Barrel Multi-Feed: createGameWithFeed for ETH/USD and start round with feed price", async function () {
    const [, p1, p2, treasury] = await ethers.getSigners();

    const Chips = await ethers.getContractFactory("CBluffChips");
    const chips = await Chips.deploy(ethers.ZeroAddress);

    const Revolver = await ethers.getContractFactory("LiarsBarRevolver");
    const revolver = await Revolver.deploy(ethers.ZeroAddress);

    const Oracle = await ethers.getContractFactory("MockPriceOracle");
    const oracle = await Oracle.deploy();
    await oracle.setFeedPrice(ETH_USD_FEED_ID, 3_500_00); // $3,500.00

    const Market = await ethers.getContractFactory("MarketBarrelGame");
    const market = await Market.deploy(
      await chips.getAddress(),
      await revolver.getAddress(),
      await oracle.getAddress(),
      treasury.address,
      ethers.ZeroAddress,
    );
    await revolver.addGameContract(await market.getAddress());

    await market.connect(p1).createGameWithFeed(0, 0, ETH_USD_FEED_ID);
    expect(await market.getGameFeed(0)).to.equal(ETH_USD_FEED_ID);

    await market.connect(p2).joinGame(0, 1);
    await market.connect(p1).startGame(0, []);

    const summary = await market.getGameSummary(0);
    expect(Number(summary.state)).to.equal(1); // Locking
    expect(Number(summary.startPrice)).to.equal(3_500_00);
  });
});
