import { time } from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { expect } from "chai";
import { ethers } from "hardhat";
import * as hre from "hardhat";

describe("MarketBarrelGame (1-Min Market & Barrel)", function () {
  before(function () {
    if (!hre.fhevm.isMock) {
      this.skip();
    }
  });

  async function deployFixture() {
    const [owner, p1, p2, treasury] = await ethers.getSigners();

    const Chips = await ethers.getContractFactory("CBluffChips");
    const chips = await Chips.deploy(ethers.ZeroAddress);
    await chips.waitForDeployment();
    const chipsAddr = await chips.getAddress();

    const Revolver = await ethers.getContractFactory("LiarsBarRevolver");
    const revolver = await Revolver.deploy(ethers.ZeroAddress);
    await revolver.waitForDeployment();

    const Oracle = await ethers.getContractFactory("MockPriceOracle");
    const oracle = await Oracle.deploy();
    await oracle.waitForDeployment();

    const Market = await ethers.getContractFactory("MarketBarrelGame");
    const market = await Market.deploy(
      chipsAddr,
      await revolver.getAddress(),
      await oracle.getAddress(),
      treasury.address,
      ethers.ZeroAddress,
    );
    await market.waitForDeployment();
    const marketAddr = await market.getAddress();

    await revolver.addGameContract(marketAddr);

    // Claim $CBLUFF and authorize MarketBarrelGame as 7-day operator
    await chips.connect(p1).claim();
    await chips.connect(p2).claim();
    const expiry = (await time.latest()) + 7 * 24 * 3600;
    await chips.connect(p1).setOperator(marketAddr, expiry);
    await chips.connect(p2).setOperator(marketAddr, expiry);

    return { chips, chipsAddr, revolver, oracle, market, marketAddr, owner, p1, p2, treasury };
  }

  it("runs a 1-min Market & Barrel round with dual-encrypted prediction+wager, challenge, and KMS settle", async function () {
    const { chips, chipsAddr, oracle, market, marketAddr, p1, p2 } = await deployFixture();

    const entryStake = 100_000_000n; // 100 CBLUFF
    await market.connect(p1).createGame(0, entryStake);
    await market.connect(p2).joinGame(0, 1);
    await market.connect(p1).startGame(0, []);

    // Both players lock encrypted direction + encrypted wager in single inputProof
    const enc1 = await hre.fhevm
      .createEncryptedInput(marketAddr, p1.address)
      .add8(1) // BULL
      .add64(150_000_000) // 150 CBLUFF
      .encrypt();

    await market.connect(p1).lockPrediction(0, enc1.handles[0], enc1.handles[1], enc1.inputProof);

    const enc2 = await hre.fhevm
      .createEncryptedInput(marketAddr, p2.address)
      .add8(0) // BEAR
      .add64(200_000_000) // 200 CBLUFF
      .encrypt();

    await market.connect(p2).lockPrediction(0, enc2.handles[0], enc2.handles[1], enc2.inputProof);

    const summaryAfterLock = await market.getGameSummary(0);
    expect(summaryAfterLock.state).to.equal(2); // Bluffing

    // p1 claims BULL (truth), p2 calls LIAR on p1
    await market.connect(p1).makeClaim(0, 1);
    await market.connect(p2).callLiar(0, p1.address);

    // Advance 60s and pump BTC price up -> p1 was honest AND right!
    await time.increase(61);
    await oracle.setPrice(101_500_00);

    await market.connect(p1).settleMarketRound(0, []);
    const summarySettling = await market.getGameSummary(0);
    expect(summarySettling.state).to.equal(3); // Settling

    const chalHandle = await market.getPendingChallengeHandle(0);
    const dec = await hre.fhevm.publicDecrypt([chalHandle]);
    await market.connect(p1).publishMarketResult(0, dec.abiEncodedClearValues, dec.decryptionProof);

    const summarySpin = await market.getGameSummary(0);
    expect(summarySpin.state).to.equal(4); // Spinning
    expect(summarySpin.pendingSpinner).to.equal(p2.address); // False accuser p2 spins!

    // p1 won 2x wager (300 CBLUFF) back -> 1000 - 100 (entry) - 150 (wager) + 300 = 1050 CBLUFF
    const p1Bal = await hre.fhevm.userDecryptEuint(
      FhevmType.euint64,
      await chips.confidentialBalanceOf(p1.address),
      chipsAddr,
      p1,
    );
    expect(p1Bal).to.equal(1_050_000_000n);

    // p2 buys shield or bribes dealer to survive
    await market.connect(p2).bribeDealer(0, []);
    const summaryNext = await market.getGameSummary(0);
    expect(summaryNext.round).to.equal(2);
    expect(summaryNext.state).to.equal(1); // Locking for round 2
  });
});
