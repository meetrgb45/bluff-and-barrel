// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./MockPriceOracle.sol";

interface AggregatorV3Interface {
    function decimals() external view returns (uint8);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

/**
 * @title ChainlinkPriceOracle
 * @notice Decentralized Chainlink AggregatorV3 adapter implementing IMarketPriceOracle
 *         for MarketBarrelGame on Ethereum Sepolia (BTC/USD, ETH/USD, LINK/USD).
 *         No off-chain API key or VAA update fee required.
 */
contract ChainlinkPriceOracle is IMarketPriceOracle {
    bytes32 public constant BTC_USD_FEED_ID = 0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43;
    bytes32 public constant ETH_USD_FEED_ID = 0xff61491a931112ddf1bd8147cd1b641375f79f5825126d665480874634fd0ace;
    bytes32 public constant LINK_USD_FEED_ID = 0x8ac0c70fff57e9aefdf5edf44b51d62c2d433653cbb2cf5cc06bb115af04d221;

    address public owner;
    mapping(bytes32 => AggregatorV3Interface) public feeds;

    constructor(address btcFeed, address ethFeed, address linkFeed) {
        owner = msg.sender;
        feeds[BTC_USD_FEED_ID] = AggregatorV3Interface(btcFeed);
        feeds[ETH_USD_FEED_ID] = AggregatorV3Interface(ethFeed);
        feeds[LINK_USD_FEED_ID] = AggregatorV3Interface(linkFeed);
    }

    function setFeed(bytes32 feedId, address aggregator) external {
        require(msg.sender == owner, "Only owner");
        feeds[feedId] = AggregatorV3Interface(aggregator);
    }

    function getUpdateFee(bytes[] calldata) external pure returns (uint256) {
        return 0;
    }

    function getLatestBtcPrice(bytes[] calldata) external payable override returns (int64) {
        return _readFeed(BTC_USD_FEED_ID);
    }

    function getLatestPrice(bytes32 feedId, bytes[] calldata) external payable override returns (int64) {
        bytes32 activeFeed = feedId == bytes32(0) ? BTC_USD_FEED_ID : feedId;
        return _readFeed(activeFeed);
    }

    function _readFeed(bytes32 feedId) internal view returns (int64) {
        AggregatorV3Interface agg = feeds[feedId];
        require(address(agg) != address(0), "Unsupported feed");

        (, int256 answer, , uint256 updatedAt, ) = agg.latestRoundData();
        require(answer > 0 && updatedAt > 0, "Invalid Chainlink price");

        uint8 dec = agg.decimals();
        if (dec > 2) {
            return int64(answer / int256(10 ** (dec - 2)));
        } else if (dec < 2) {
            return int64(answer * int256(10 ** (2 - dec)));
        }
        return int64(answer);
    }
}
