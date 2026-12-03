import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";

const PYTH_SEPOLIA = "0xDd24F84d36BF92C65F92307595335bdFab5Bbd21";
const MARKET_BARREL = "0x7408758510EF91D5395cBAe08fb4EBE7a50361d6";

async function main() {
  const [deployer] = await ethers.getSigners();
  console.log("Deploying PythPriceOracle with:", deployer.address);

  const PythOracle = await ethers.getContractFactory("PythPriceOracle");
  const pythOracle = await PythOracle.deploy(PYTH_SEPOLIA);
  await pythOracle.waitForDeployment();
  const pythOracleAddr = await pythOracle.getAddress();
  console.log("PythPriceOracle deployed:", pythOracleAddr);

  const market = await ethers.getContractAt("MarketBarrelGame", MARKET_BARREL);
  await (await market.setOracle(pythOracleAddr)).wait();
  console.log("MarketBarrelGame.setOracle() updated ✓");

  const deployPath = path.join(__dirname, "../deployments/eth-sepolia.json");
  const json = JSON.parse(fs.readFileSync(deployPath, "utf8"));
  json.contracts.PythPriceOracle = pythOracleAddr;
  json.contracts.PythSepolia = PYTH_SEPOLIA;
  fs.writeFileSync(deployPath, JSON.stringify(json, null, 2) + "\n");
  console.log("Updated deployments/eth-sepolia.json ✓");
  console.log(`VITE_PYTH_ORACLE_ADDRESS=${pythOracleAddr}`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
