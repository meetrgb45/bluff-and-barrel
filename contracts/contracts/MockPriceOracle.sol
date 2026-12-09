// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

/**
 * @title IMarketPriceOracle
 * @notice Minimal pull/push price oracle interface for Market & Barrel.
 *         Compatible with Pyth Pull Oracle adapters, Chainlink AggregatorV3 adapters,
 *         or local mock oracles in tests.
 */
interface IMarketPriceOracle {
    function getLatestBtcPrice(bytes[] calldata updateData) external payable returns (int64 price);
    function getLatestPrice(bytes32 feedId, bytes[] calldata updateData) external payable returns (int64 price);
}

/**
 * @title MockPriceOracle
 * @notice Testnet/local mock oracle for Hardhat FHEVM tests.
 */
contract MockPriceOracle is IMarketPriceOracle {
    int64 public currentPrice = 100_000_00; // $100,000.00 (2 decimals)
    mapping(bytes32 => int64) public feedPrices;

    function setPrice(int64 _price) external {
        currentPrice = _price;
    }

    function setFeedPrice(bytes32 feedId, int64 _price) external {
        feedPrices[feedId] = _price;
    }

    function getLatestBtcPrice(bytes[] calldata) external payable override returns (int64) {
        return currentPrice;
    }

    function getLatestPrice(bytes32 feedId, bytes[] calldata) external payable override returns (int64) {
        int64 fp = feedPrices[feedId];
        return fp > 0 ? fp : currentPrice;
    }
}
