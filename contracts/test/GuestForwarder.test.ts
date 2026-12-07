import { time } from "@nomicfoundation/hardhat-toolbox/network-helpers";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { expect } from "chai";
import { ethers } from "hardhat";
import * as hre from "hardhat";

describe("BluffForwarder (Gasless Guest Mode ERC-2771)", function () {
  before(function () {
    if (!hre.fhevm.isMock) {
      this.skip();
    }
  });

  async function signForwardRequest(
    forwarder: any,
    signer: any,
    to: string,
    data: string,
    gas = 5_000_000n,
  ) {
    const network = await ethers.provider.getNetwork();
    const nonce = await forwarder.nonces(signer.address);
    const deadline = BigInt((await time.latest()) + 3600);

    const domain = {
      name: "BluffAndBarrel",
      version: "1",
      chainId: network.chainId,
      verifyingContract: await forwarder.getAddress(),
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
      from: signer.address,
      to,
      value: 0n,
      gas,
      nonce,
      deadline,
      data,
    };

    const signature = await signer.signTypedData(domain, types, value);
    return { ...value, signature };
  }

  it("lets a 0-ETH guest create, join, deal, and decrypt their own FHE hand via relayer", async function () {
    const [relayer, p2] = await ethers.getSigners();
    const guest = ethers.Wallet.createRandom().connect(ethers.provider);
    expect(await ethers.provider.getBalance(guest.address)).to.equal(0n);

    const Forwarder = await ethers.getContractFactory("BluffForwarder");
    const forwarder = await Forwarder.deploy();
    await forwarder.waitForDeployment();
    const forwarderAddr = await forwarder.getAddress();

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
      relayer.address,
      forwarderAddr,
    );
    await game.waitForDeployment();
    const gameAddr = await game.getAddress();

    await deck.setGameContract(gameAddr);
    await revolver.addGameContract(gameAddr);

    // 1. 0-ETH Guest creates game via relayer
    const createData = game.interface.encodeFunctionData("createGame", [0, 0n]);
    const req1 = await signForwardRequest(forwarder, guest, gameAddr, createData);
    await (await forwarder.connect(relayer).execute(req1)).wait();

    const [p0Addr] = await game.getPlayer(0, 0);
    expect(p0Addr).to.equal(guest.address);

    // 2. p2 joins
    await game.connect(p2).joinGame(0, 1);

    // 3. 0-ETH Guest starts game & relayer deals both players
    const startData = game.interface.encodeFunctionData("startGame", [0]);
    const req2 = await signForwardRequest(forwarder, guest, gameAddr, startData);
    await (await forwarder.connect(relayer).execute(req2)).wait();

    // Verify startGame stopped in Dealing (state = 1) and didn't deal player 0 yet
    const gsDealing = await game.getGameState(0);
    expect(gsDealing.state).to.equal(1); // Dealing

    const dealData = game.interface.encodeFunctionData("dealNextPlayer", [0]);
    await (await forwarder.connect(relayer).execute(await signForwardRequest(forwarder, guest, gameAddr, dealData))).wait();
    await (await forwarder.connect(relayer).execute(await signForwardRequest(forwarder, guest, gameAddr, dealData))).wait();

    const gsPlay = await game.getGameState(0);
    expect(gsPlay.state).to.equal(2); // PlayerTurn

    // 4. 0-ETH Guest decrypts their own FHE hand!
    const handles = await deck.getHandHashes(1n, guest.address);
    const card0 = await hre.fhevm.userDecryptEuint(
      FhevmType.euint8,
      handles[0],
      await deck.getAddress(),
      guest,
    );
    expect(card0).to.be.lessThan(4);
    expect(await ethers.provider.getBalance(guest.address)).to.equal(0n);
  });
});
