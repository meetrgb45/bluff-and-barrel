import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";

const PYTH_SEPOLIA = "0xDd24F84d36BF92C65F92307595335bdFab5Bbd21";

async function main() {
  const [deployer] = await ethers.getSigners();
  const deployPath = path.join(__dirname, "../deployments/eth-sepolia.json");
  const json = JSON.parse(fs.readFileSync(deployPath, "utf8"));

  const forwarderAddr = json.contracts.BluffForwarder;
  const revolverAddr = json.contracts.LiarsBarRevolver;
  const chipsAddr = json.contracts.CBluffChips;

  console.log("Deploying PythPriceOracle & MarketBarrelGame with:", deployer.address);

  const PythOracle = await ethers.getContractFactory("PythPriceOracle");
  const pythOracle = await PythOracle.deploy(PYTH_SEPOLIA);
  await pythOracle.waitForDeployment();
  const pythOracleAddr = await pythOracle.getAddress();
  console.log("PythPriceOracle:", pythOracleAddr);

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
  console.log("Revolver linked ✓");

  json.contracts.PythPriceOracle = pythOracleAddr;
  json.contracts.MarketBarrelGame = marketBarrelAddr;
  fs.writeFileSync(deployPath, JSON.stringify(json, null, 2) + "\n");
  console.log(`VITE_MARKET_BARREL_ADDRESS=${marketBarrelAddr}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
