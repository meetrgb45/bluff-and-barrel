import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";

async function main() {
  const [deployer] = await ethers.getSigners();
  const bal = await ethers.provider.getBalance(deployer.address);
  console.log("Deploying with:", deployer.address, "Balance:", ethers.formatEther(bal), "ETH");
  if (bal === 0n) {
    throw new Error("Deployer has 0 Sepolia ETH");
  }

  const USDC = "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238";
  const PYTH_ORACLE = "0x521cdc02BFbdA8497f48E03C111A8a314F084319";
  const TREASURY = deployer.address;

  // 0. BluffForwarder (ERC-2771 Trusted Forwarder for Guest / Gasless Mode)
  const Forwarder = await ethers.getContractFactory("BluffForwarder");
  const forwarder = await Forwarder.deploy();
  await forwarder.waitForDeployment();
  const forwarderAddr = await forwarder.getAddress();
  console.log("BluffForwarder:", forwarderAddr);

  // 1. Shared Revolver
  const Revolver = await ethers.getContractFactory("LiarsBarRevolver");
  const revolver = await Revolver.deploy(ethers.ZeroAddress);
  await revolver.waitForDeployment();
  const revolverAddr = await revolver.getAddress();
  console.log("LiarsBarRevolver:", revolverAddr);

  // 2. CBluffChips (ERC-7984)
  const Chips = await ethers.getContractFactory("CBluffChips");
  const chips = await Chips.deploy(forwarderAddr);
  await chips.waitForDeployment();
  const chipsAddr = await chips.getAddress();
  console.log("CBluffChips:", chipsAddr);

  // 3. Basic Mode
  const Deck = await ethers.getContractFactory("LiarsBarDeck");
  const deck = await Deck.deploy(ethers.ZeroAddress);
  await deck.waitForDeployment();
  const deckAddr = await deck.getAddress();
  console.log("LiarsBarDeck:", deckAddr);

  const Game = await ethers.getContractFactory("LiarsBarGame");
  const game = await Game.deploy(deckAddr, revolverAddr, USDC, TREASURY, forwarderAddr);
  await game.waitForDeployment();
  const gameAddr = await game.getAddress();
  console.log("LiarsBarGame:", gameAddr);

  await (await deck.setGameContract(gameAddr)).wait();
  await (await revolver.addGameContract(gameAddr)).wait();
  await (await game.setChips(chipsAddr)).wait();
  console.log("Basic linked ✓");

  // 4. Devil Mode
  const DevilDeck = await ethers.getContractFactory("LiarsBarDevilDeck");
  const devilDeck = await DevilDeck.deploy(ethers.ZeroAddress);
  await devilDeck.waitForDeployment();
  const devilDeckAddr = await devilDeck.getAddress();
  console.log("LiarsBarDevilDeck:", devilDeckAddr);

  const DevilGame = await ethers.getContractFactory("LiarsBarDevilGame");
  const devilGame = await DevilGame.deploy(devilDeckAddr, revolverAddr, USDC, TREASURY, forwarderAddr);
  await devilGame.waitForDeployment();
  const devilGameAddr = await devilGame.getAddress();
  console.log("LiarsBarDevilGame:", devilGameAddr);

  await (await devilDeck.setGameContract(devilGameAddr)).wait();
  await (await revolver.addGameContract(devilGameAddr)).wait();
  console.log("Devil linked ✓");

  // 5. Chaos Mode
  const ChaosDeck = await ethers.getContractFactory("LiarsBarChaosDeck");
  const chaosDeck = await ChaosDeck.deploy(ethers.ZeroAddress);
  await chaosDeck.waitForDeployment();
  const chaosDeckAddr = await chaosDeck.getAddress();
  console.log("LiarsBarChaosDeck:", chaosDeckAddr);

  const ChaosGame = await ethers.getContractFactory("LiarsBarChaosGame");
  const chaosGame = await ChaosGame.deploy(chaosDeckAddr, revolverAddr, USDC, TREASURY, forwarderAddr);
  await chaosGame.waitForDeployment();
  const chaosGameAddr = await chaosGame.getAddress();
  console.log("LiarsBarChaosGame:", chaosGameAddr);

  await (await chaosDeck.setGameContract(chaosGameAddr)).wait();
  await (await revolver.addGameContract(chaosGameAddr)).wait();
  console.log("Chaos linked ✓");

  // 6. BtcMiniMarket (fixed FHE.fromExternal)
  const BtcMarket = await ethers.getContractFactory("BtcMiniMarket");
  const btcMarket = await BtcMarket.deploy(deployer.address);
  await btcMarket.waitForDeployment();
  const btcMarketAddr = await btcMarket.getAddress();
  console.log("BtcMiniMarket:", btcMarketAddr);

  // 7. Market & Barrel (1-Min Market Mode, reusing PythPriceOracle)
  const MarketBarrel = await ethers.getContractFactory("MarketBarrelGame");
  const marketBarrel = await MarketBarrel.deploy(chipsAddr, revolverAddr, PYTH_ORACLE, TREASURY, forwarderAddr);
  await marketBarrel.waitForDeployment();
  const marketBarrelAddr = await marketBarrel.getAddress();
  console.log("MarketBarrelGame:", marketBarrelAddr);

  await (await revolver.addGameContract(marketBarrelAddr)).wait();
  console.log("MarketBarrel linked ✓");

  // Save deployment JSON
  const out = {
    network: "eth-sepolia",
    chainId: 11155111,
    deployer: deployer.address,
    contracts: {
      BluffForwarder: forwarderAddr,
      LiarsBarRevolver: revolverAddr,
      CBluffChips: chipsAddr,
      LiarsBarDeck: deckAddr,
      LiarsBarGame: gameAddr,
      LiarsBarDevilDeck: devilDeckAddr,
      LiarsBarDevilGame: devilGameAddr,
      LiarsBarChaosDeck: chaosDeckAddr,
      LiarsBarChaosGame: chaosGameAddr,
      BtcMiniMarket: btcMarketAddr,
      PythPriceOracle: PYTH_ORACLE,
      MarketBarrelGame: marketBarrelAddr,
      USDC,
    },
    deployedAt: new Date().toISOString().slice(0, 10),
    fhe: "Zama fhEVM — @fhevm/solidity ^0.11.1",
  };
  fs.writeFileSync(
    path.join(__dirname, "../deployments/eth-sepolia.json"),
    JSON.stringify(out, null, 2) + "\n"
  );

  console.log("\n=== ENV VARS ===");
  console.log(`VITE_FORWARDER_ADDRESS=${forwarderAddr}`);
  console.log(`VITE_REVOLVER_ADDRESS=${revolverAddr}`);
  console.log(`VITE_CBLUFF_ADDRESS=${chipsAddr}`);
  console.log(`VITE_GAME_ADDRESS=${gameAddr}`);
  console.log(`VITE_DECK_ADDRESS=${deckAddr}`);
  console.log(`VITE_DEVIL_GAME_ADDRESS=${devilGameAddr}`);
  console.log(`VITE_DEVIL_DECK_ADDRESS=${devilDeckAddr}`);
  console.log(`VITE_CHAOS_GAME_ADDRESS=${chaosGameAddr}`);
  console.log(`VITE_CHAOS_DECK_ADDRESS=${chaosDeckAddr}`);
  console.log(`VITE_BTC_MINI_MARKET_ADDRESS=${btcMarketAddr}`);
  console.log(`VITE_MARKET_BARREL_ADDRESS=${marketBarrelAddr}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
