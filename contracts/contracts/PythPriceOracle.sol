// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import "./MockPriceOracle.sol";

interface IPyth {
    struct Price {
        int64 price;
        uint64 conf;
        int32 expo;
        uint256 publishTime;
    }

    function getUpdateFee(bytes[] calldata updateData) external view returns (uint256 feeAmount);
    function updatePriceFeeds(bytes[] calldata updateData) external payable;
    function getPriceNoOlderThan(bytes32 id, uint256 age) external view returns (Price memory price);
}

/**
 * @title PythPriceOracle
 * @notice Decentralized Pyth Pull Oracle adapter implementing IMarketPriceOracle
 *         for MarketBarrelGame on Ethereum Sepolia.
 */
contract PythPriceOracle is IMarketPriceOracle {
    IPyth public immutable pyth;
    bytes32 public constant BTC_USD_FEED_ID = 0xe62df6c8b4a85fe1a67db44dc12de5db330f7ac66b72dc658afedf0f4a415b43;
    uint256 public constant MAX_AGE = 300; // 5 minutes max staleness on testnet

    constructor(address _pyth) {
        pyth = IPyth(_pyth);
    }

    function getUpdateFee(bytes[] calldata updateData) external view returns (uint256) {
        if (updateData.length == 0) return 0;
        return pyth.getUpdateFee(updateData);
    }

    function getLatestBtcPrice(bytes[] calldata updateData) external payable override returns (int64) {
        if (updateData.length > 0) {
            uint256 fee = pyth.getUpdateFee(updateData);
            require(msg.value >= fee, "Insufficient Pyth fee");
            pyth.updatePriceFeeds{value: fee}(updateData);
        }

        IPyth.Price memory p = pyth.getPriceNoOlderThan(BTC_USD_FEED_ID, MAX_AGE);
        require(p.price > 0, "Invalid Pyth price");

        // Normalize Pyth price to 2 decimals (e.g. $95,123.45 -> 9512345)
        if (p.expo < -2) {
            uint256 divisor = 10 ** uint32(-2 - p.expo);
            return int64(int256(p.price) / int256(divisor));
        } else if (p.expo > -2) {
            uint256 mult = 10 ** uint32(p.expo + 2);
            return int64(int256(p.price) * int256(mult));
        }
        return p.price;
    }
}
