import { ethers } from "hardhat";
import * as fs from "fs";
import * as path from "path";

const CHAINLINK_SEPOLIA = {
  BTC_USD: "0x1b44F3514812d835EB1BDB0acB33d3fA3351Ee43",
  ETH_USD: "0x694AA1769357215DE4FAC081bf1f309aDC325306",
  LINK_USD: "0xc59E3633BAAC79493d908e63626716e204A45EdF",
};

async function main() {
  const [deployer] = await ethers.getSigners();
  const deployPath = path.join(__dirname, "../deployments/eth-sepolia.json");
  const json = JSON.parse(fs.readFileSync(deployPath, "utf8"));
  const marketBarrelAddr = json.contracts.MarketBarrelGame;

  console.log("Deploying ChainlinkPriceOracle with:", deployer.address);
  const Oracle = await ethers.getContractFactory("ChainlinkPriceOracle");
  const oracle = await Oracle.deploy(
    CHAINLINK_SEPOLIA.BTC_USD,
    CHAINLINK_SEPOLIA.ETH_USD,
    CHAINLINK_SEPOLIA.LINK_USD
  );
  await oracle.waitForDeployment();
  const oracleAddr = await oracle.getAddress();
  console.log("ChainlinkPriceOracle:", oracleAddr);

  const marketBarrel = await ethers.getContractAt("MarketBarrelGame", marketBarrelAddr);
  await (await marketBarrel.setOracle(oracleAddr)).wait();
  console.log("MarketBarrelGame.setOracle() updated ✓");

  json.contracts.ChainlinkPriceOracle = oracleAddr;
  json.contracts.ChainlinkFeeds = CHAINLINK_SEPOLIA;
  fs.writeFileSync(deployPath, JSON.stringify(json, null, 2) + "\n");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
