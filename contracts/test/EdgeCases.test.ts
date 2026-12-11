import { time } from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { expect } from "chai";
import { ethers } from "hardhat";
import * as hre from "hardhat";

describe("Gameplay Scenarios & Edge Cases (Offline FHEVM)", function () {
  before(function () {
    if (!hre.fhevm.isMock) {
      this.skip();
    }
  });

  async function deployBasic() {
    const [p1, p2, p3, treasury] = await ethers.getSigners();
    const Forwarder = await ethers.getContractFactory("BluffForwarder");
    const forwarder = await Forwarder.deploy();
    const fwdAddr = await forwarder.getAddress();

    const Revolver = await ethers.getContractFactory("LiarsBarRevolver");
    const revolver = await Revolver.deploy(ethers.ZeroAddress);

    const Deck = await ethers.getContractFactory("LiarsBarDeck");
    const deck = await Deck.deploy(ethers.ZeroAddress);

    const Game = await ethers.getContractFactory("LiarsBarGame");
    const game = await Game.deploy(
      await deck.getAddress(),
      await revolver.getAddress(),
      ethers.ZeroAddress,
      treasury.address,
      fwdAddr,
    );
    const gameAddr = await game.getAddress();
    await deck.setGameContract(gameAddr);
    await revolver.addGameContract(gameAddr);

    return { p1, p2, p3, treasury, forwarder, revolver, deck, game };
  }

  it("Basic: survives spin -> Round 2 re-deal (even by non-host alive player) -> Bang -> GameOver", async function () {
    const { p1, p2, p3, game } = await deployBasic();

    await game.connect(p1).createGame(0, 0);
    await game.connect(p2).joinGame(0, 1);
    await game.connect(p3).joinGame(0, 2);
    await game.connect(p1).startGame(0);
    await game.connect(p1).dealNextPlayer(0);
    await game.connect(p1).dealNextPlayer(0);
    await game.connect(p1).dealNextPlayer(0);

    // Loop rounds until GameOver (at most ~18 spins * ~6 steps each)
    let safety = 0;
    while (safety++ < 150) {
      const [state, , , turnIdx] = await game.getGameState(0);
      const s = Number(state);
      if (s === 5) break; // GameOver

      if (s === 1) {
        // Dealing — non-host alive player (p2 or p3) can drive dealNextPlayer
        const p2Info = await game.getPlayer(0, 1);
        const caller = p2Info.alive ? p2 : p3;
        await game.connect(caller).dealNextPlayer(0);
      } else if (s === 2) {
        // PlayerTurn
        const pInfo = await game.getPlayer(0, Number(turnIdx));
        const active = [p1, p2, p3].find((x) => x.address.toLowerCase() === pInfo.addr.toLowerCase())!;
        const [claimant] = await game.getLastClaim(0);
        if (claimant !== ethers.ZeroAddress && claimant.toLowerCase() !== active.address.toLowerCase()) {
          await game.connect(active).callLiar(0);
        } else {
          await game.connect(active).playCards(0, [0]);
        }
      } else if (s === 3) {
        // Challenging
        const ch = await game.getPendingChallengeHandle(0);
        const dec = await hre.fhevm.publicDecrypt([ch]);
        await game.connect(p2).publishChallengeResult(
          0,
          Boolean(dec.clearValues[ch]),
          dec.abiEncodedClearValues,
          dec.decryptionProof,
        );
      } else if (s === 4) {
        // Spinning
        const sh = await game.getPendingSpinHandle(0);
        const dec = await hre.fhevm.publicDecrypt([sh]);
        await game.connect(p2).publishSpinResult(
          0,
          Boolean(dec.clearValues[sh]),
          dec.abiEncodedClearValues,
          dec.decryptionProof,
        );
      }
    }

    const [finalState, , , , aliveCount, winner] = await game.getGameState(0);
    expect(Number(finalState)).to.equal(5); // GameOver
    expect(Number(aliveCount)).to.equal(1);
    expect(winner).to.not.equal(ethers.ZeroAddress);
  });

  it("Basic: forceTimeout works after 60s inactivity and rejects early timeout", async function () {
    const { p1, p2, game } = await deployBasic();

    await game.connect(p1).createGame(0, 0);
    await game.connect(p2).joinGame(0, 1);
    await game.connect(p1).startGame(0);
    await game.connect(p1).dealNextPlayer(0);
    await game.connect(p1).dealNextPlayer(0);

    await expect(game.connect(p2).forceTimeout(0)).to.be.reverted;

    await time.increase(61);
    await game.connect(p2).forceTimeout(0);

    // After timeout, turn either advances or goes to Spinning
    const [state] = await game.getGameState(0);
    expect([2, 4]).to.include(Number(state));
  });

  it("Market & Barrel: unchallenged round advances directly to Round 2 without reverting", async function () {
    const [owner, p1, p2, treasury] = await ethers.getSigners();
    const Chips = await ethers.getContractFactory("CBluffChips");
    const chips = await Chips.deploy(ethers.ZeroAddress);
    const Revolver = await ethers.getContractFactory("LiarsBarRevolver");
    const revolver = await Revolver.deploy(ethers.ZeroAddress);
    const Oracle = await ethers.getContractFactory("MockPriceOracle");
    const oracle = await Oracle.deploy();
    const Market = await ethers.getContractFactory("MarketBarrelGame");
    const market = await Market.deploy(
      await chips.getAddress(),
      await revolver.getAddress(),
      await oracle.getAddress(),
      treasury.address,
      ethers.ZeroAddress,
    );
    await revolver.addGameContract(await market.getAddress());

    await chips.connect(p1).claim();
    await chips.connect(p2).claim();
    const expiry = (await time.latest()) + 7 * 86400;
    await chips.connect(p1).setOperator(await market.getAddress(), expiry);
    await chips.connect(p2).setOperator(await market.getAddress(), expiry);

    await market.connect(p1).createGame(0, 0);
    await market.connect(p2).joinGame(0, 1);
    await market.connect(p1).startGame(0, []);

    // Fast-forward past 60s with NO callLiar
    await time.increase(62);
    await oracle.connect(owner).setPrice(102_000_00);
    await market.connect(p1).settleMarketRound(0, []);

    const summary = await market.getGameSummary(0);
    expect(Number(summary.state)).to.equal(1); // Back to Locking
    expect(Number(summary.round)).to.equal(2); // Round 2 started
    expect(Number(summary.startPrice)).to.equal(102_000_00);
  });

  it("Guest ERC-2771: 0-ETH guest claims $CBLUFF, sets operator, and creates Market & Barrel game", async function () {
    const [, , , treasury] = await ethers.getSigners();
    const [relayer] = await ethers.getSigners();

    const Forwarder = await ethers.getContractFactory("BluffForwarder");
    const forwarder = await Forwarder.deploy();
    const fwdAddr = await forwarder.getAddress();

    const Chips = await ethers.getContractFactory("CBluffChips");
    const chips = await Chips.deploy(fwdAddr);
    const chipsAddr = await chips.getAddress();

    const Revolver = await ethers.getContractFactory("LiarsBarRevolver");
    const revolver = await Revolver.deploy(ethers.ZeroAddress);
    const Oracle = await ethers.getContractFactory("MockPriceOracle");
    const oracle = await Oracle.deploy();
    const Market = await ethers.getContractFactory("MarketBarrelGame");
    const market = await Market.deploy(
      chipsAddr,
      await revolver.getAddress(),
      await oracle.getAddress(),
      treasury.address,
      fwdAddr,
    );
    const marketAddr = await market.getAddress();
    await revolver.addGameContract(marketAddr);

    // Ephemeral 0-ETH guest wallet
    const guest = ethers.Wallet.createRandom();
    expect(await ethers.provider.getBalance(guest.address)).to.equal(0n);

    const signForward = async (to: string, data: string) => {
      const nonce = await forwarder.nonces(guest.address);
      const deadline = (await time.latest()) + 3600;
      const domain = {
        name: "BluffAndBarrel",
        version: "1",
        chainId: (await ethers.provider.getNetwork()).chainId,
        verifyingContract: fwdAddr,
      };
      const types = {
        ForwardRequest: [
          { name: "from", type: "address" },
          { name: "to", type: "address" },
          { name: "value", type: "uint256" },
          { name: "gas", type: "uint256" },
          { name: "nonce", type: "uint256" },
          { name: "deadline", type: "uint48" },
          { name: "data", type: "bytes" },
        ],
      };
      const value = {
        from: guest.address,
        to,
        value: 0n,
        gas: 1_500_000n,
        nonce,
        deadline,
        data,
      };
      const signature = await guest.signTypedData(domain, types, value);
      return { from: guest.address, to, value: 0n, gas: 1_500_000n, deadline, data, signature };
    };

    // 1. Guest claims $CBLUFF via relayer
    const claimReq = await signForward(chipsAddr, chips.interface.encodeFunctionData("claim"));
    await forwarder.connect(relayer).execute(claimReq, { gasLimit: 1_800_000n });

    // 2. Guest authorizes MarketBarrelGame via relayer
    const expiry = (await time.latest()) + 7 * 86400;
    const opReq = await signForward(chipsAddr, chips.interface.encodeFunctionData("setOperator", [marketAddr, expiry]));
    await forwarder.connect(relayer).execute(opReq, { gasLimit: 1_800_000n });
    expect(await chips.isOperator(guest.address, marketAddr)).to.equal(true);

    // 3. Guest creates a SOL/USD Market & Barrel table with 100 $CBLUFF entry stake
    const SOL_FEED = "0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";
    const createReq = await signForward(
      marketAddr,
      market.interface.encodeFunctionData("createGameWithFeed", [2, 100_000_000n, SOL_FEED]),
    );
    await forwarder.connect(relayer).execute(createReq, { gasLimit: 1_800_000n });

    expect(await market.getGameFeed(0)).to.equal(SOL_FEED);
    const p0 = await market.getPlayer(0, 0);
    expect(p0.addr.toLowerCase()).to.equal(guest.address.toLowerCase());
  });
});
