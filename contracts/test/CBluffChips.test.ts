import { time } from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { expect } from "chai";
import { ethers } from "hardhat";
import * as hre from "hardhat";

describe("CBluffChips (ERC-7984)", function () {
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

    const Deck = await ethers.getContractFactory("LiarsBarDeck");
    const deck = await Deck.deploy(ethers.ZeroAddress);
    await deck.waitForDeployment();

    const Revolver = await ethers.getContractFactory("LiarsBarRevolver");
    const revolver = await Revolver.deploy(ethers.ZeroAddress);
    await revolver.waitForDeployment();

    const Game = await ethers.getContractFactory("LiarsBarGame");
    const game = await Game.deploy(
      await deck.getAddress(),
      await revolver.getAddress(),
      ethers.ZeroAddress,
      treasury.address,
      ethers.ZeroAddress,
    );
    await game.waitForDeployment();
    const gameAddr = await game.getAddress();

    await deck.setGameContract(gameAddr);
    await revolver.addGameContract(gameAddr);
    await game.setChips(chipsAddr);

    return { chips, chipsAddr, game, gameAddr, owner, p1, p2, treasury };
  }

  it("claims 1,000 CBLUFF from faucet and enforces 1-hour cooldown", async function () {
    const { chips, chipsAddr, p1 } = await deployFixture();

    await chips.connect(p1).claim();
    const encBal = await chips.confidentialBalanceOf(p1.address);
    const bal = await hre.fhevm.userDecryptEuint(
      FhevmType.euint64,
      encBal,
      chipsAddr,
      p1,
    );
    expect(bal).to.equal(1_000_000_000n); // 1,000 * 10^6

    await expect(chips.connect(p1).claim()).to.be.revertedWith("Claim cooldown active");

    await time.increase(3600);
    await chips.connect(p1).claim();
    const encBal2 = await chips.confidentialBalanceOf(p1.address);
    const bal2 = await hre.fhevm.userDecryptEuint(
      FhevmType.euint64,
      encBal2,
      chipsAddr,
      p1,
    );
    expect(bal2).to.equal(2_000_000_000n);
  });

  it("supports 7-day setOperator and confidential game entry + winner payout", async function () {
    const { chips, chipsAddr, game, gameAddr, p1, p2, treasury } = await deployFixture();

    await chips.connect(p1).claim();
    await chips.connect(p2).claim();

    const latest = await time.latest();
    const expiry = latest + 7 * 24 * 3600;
    await chips.connect(p1).setOperator(gameAddr, expiry);
    await chips.connect(p2).setOperator(gameAddr, expiry);

    expect(await chips.isOperator(p1.address, gameAddr)).to.be.true;
    expect(await chips.isOperator(p2.address, gameAddr)).to.be.true;

    const stake = 100_000_000n; // 100 CBLUFF
    await game.connect(p1).createGameWithChips(0, stake);
    await game.connect(p2).joinGame(0, 1);
    await game.connect(p1).startGame(0);
    await game.connect(p1).dealNextPlayer(0);
    await game.connect(p1).dealNextPlayer(0);

    // Check p1 balance reduced by 100 CBLUFF -> 900 CBLUFF
    const p1BalAfterJoin = await hre.fhevm.userDecryptEuint(
      FhevmType.euint64,
      await chips.confidentialBalanceOf(p1.address),
      chipsAddr,
      p1,
    );
    expect(p1BalAfterJoin).to.equal(900_000_000n);

    // Play cards until one player has >= 5 points and executes the other
    const signers = [p1, p2];
    const findTurnSigner = async () => {
      const gs = await game.getGameState(0);
      const [turnAddr] = await game.getPlayer(0, gs.currentTurnIndex);
      return signers.find((s) => s.address === turnAddr)!;
    };

    // Each player plays 3 + 2 cards over 2 turns (using indices 0,1,2 then 3,4)
    const s1 = await findTurnSigner();
    await game.connect(s1).playCards(0, [0, 1, 2]);
    const s2 = await findTurnSigner();
    await game.connect(s2).playCards(0, [0, 1, 2]);
    const s3 = await findTurnSigner();
    await game.connect(s3).playCards(0, [3, 4]);

    // s3 now has 5 points and is not current turn; next turn is s2 -> let s2 play [3,4] or s3 useExecute on their turn
    const s4 = await findTurnSigner();
    await game.connect(s4).playCards(0, [3, 4]);

    // Now s3's turn with 5 points -> Execute s4!
    const winner = await findTurnSigner();
    await game.connect(winner).useExecute(0);

    const gsEnd = await game.getGameState(0);
    expect(gsEnd.winner).to.equal(winner.address);

    // Pot = 200 CBLUFF, 5% fee = 10 CBLUFF, winner payout = 190 CBLUFF -> 900 + 190 = 1090 CBLUFF
    const winnerBal = await hre.fhevm.userDecryptEuint(
      FhevmType.euint64,
      await chips.confidentialBalanceOf(winner.address),
      chipsAddr,
      winner,
    );
    expect(winnerBal).to.equal(1_090_000_000n);

    const treasuryBal = await hre.fhevm.userDecryptEuint(
      FhevmType.euint64,
      await chips.confidentialBalanceOf(treasury.address),
      chipsAddr,
      treasury,
    );
    expect(treasuryBal).to.equal(10_000_000n);
  });
});
