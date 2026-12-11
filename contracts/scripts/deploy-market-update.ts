import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";

async function main() {
  const [deployer] = await ethers.getSigners();
  const deployPath = path.join(__dirname, "../deployments/eth-sepolia.json");
  const json = JSON.parse(fs.readFileSync(deployPath, "utf8"));

  const forwarderAddr = json.contracts.BluffForwarder;
  const revolverAddr = json.contracts.LiarsBarRevolver;
  const pythOracleAddr = json.contracts.PythPriceOracle;
  const basicGameAddr = json.contracts.LiarsBarGame;

  console.log("Deploying fixed CBluffChips & MarketBarrelGame with:", deployer.address);

  const Chips = await ethers.getContractFactory("CBluffChips");
  const chips = await Chips.deploy(forwarderAddr);
  await chips.waitForDeployment();
  const chipsAddr = await chips.getAddress();
  console.log("CBluffChips:", chipsAddr);

  const MarketBarrel = await ethers.getContractFactory("MarketBarrelGame");
  const marketBarrel = await MarketBarrel.deploy(
    chipsAddr,
    revolverAddr,
    pythOracleAddr,
    deployer.address,
    forwarderAddr
  );
  await marketBarrel.waitForDeployment();
  const marketBarrelAddr = await marketBarrel.getAddress();
  console.log("MarketBarrelGame:", marketBarrelAddr);

  const revolver = await ethers.getContractAt("LiarsBarRevolver", revolverAddr);
  await (await revolver.addGameContract(marketBarrelAddr)).wait();
  const basicGame = await ethers.getContractAt("LiarsBarGame", basicGameAddr);
  await (await basicGame.setChips(chipsAddr)).wait();
  console.log("Revolver & BasicGame linked ✓");

  json.contracts.CBluffChips = chipsAddr;
  json.contracts.MarketBarrelGame = marketBarrelAddr;
  fs.writeFileSync(deployPath, JSON.stringify(json, null, 2) + "\n");
  console.log(`VITE_CBLUFF_ADDRESS=${chipsAddr}`);
  console.log(`VITE_MARKET_BARREL_ADDRESS=${marketBarrelAddr}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
