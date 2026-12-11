// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Context} from "@openzeppelin/contracts/utils/Context.sol";
import {ERC2771Context} from "@openzeppelin/contracts/metatx/ERC2771Context.sol";

/**
 * @title CBluffChips ($CBLUFF)
 * @notice ERC-7984 confidential chip token for Bluff & Barrel and Market & Barrel.
 *         Supports ERC-2771 meta-transactions for gasless Guest Mode.
 */
contract CBluffChips is ERC7984, ZamaEthereumConfig, Ownable, ERC2771Context {
    uint64 public constant CLAIM_AMOUNT = 1_000_000_000; // 1,000 CBLUFF (6 decimals)
    uint256 public constant CLAIM_COOLDOWN = 1 hours;

    mapping(address => uint256) public lastClaim;

    event ChipsClaimed(address indexed user, uint256 timestamp);

    constructor(address trustedForwarder)
        ERC7984("Bluff & Barrel Chips", "CBLUFF", "")
        Ownable(msg.sender)
        ERC2771Context(trustedForwarder)
    {}

    function _msgSender() internal view override(Context, ERC2771Context) returns (address) {
        return ERC2771Context._msgSender();
    }

    function _msgData() internal view override(Context, ERC2771Context) returns (bytes calldata) {
        return ERC2771Context._msgData();
    }

    function _contextSuffixLength() internal view override(Context, ERC2771Context) returns (uint256) {
        return ERC2771Context._contextSuffixLength();
    }

    /**
     * @notice Override ERC7984.setOperator so ERC-2771 meta-txs authorize `_msgSender()` instead of the forwarder.
     */
    function setOperator(address operator, uint48 until) public override {
        _setOperator(_msgSender(), operator, until);
    }

    /**
     * @notice Free faucet: mints 1,000 confidential $CBLUFF to caller once per hour.
     */
    function claim() external {
        address sender = _msgSender();
        require(block.timestamp >= lastClaim[sender] + CLAIM_COOLDOWN, "Claim cooldown active");
        lastClaim[sender] = block.timestamp;
        _mint(sender, FHE.asEuint64(CLAIM_AMOUNT));
        emit ChipsClaimed(sender, block.timestamp);
    }

    /**
     * @notice Owner-only mint for seeding house/tournament rewards.
     */
    function mintTo(address to, uint64 amount) external onlyOwner {
        _mint(to, FHE.asEuint64(amount));
    }

    function canClaim(address user) external view returns (bool) {
        return block.timestamp >= lastClaim[user] + CLAIM_COOLDOWN;
    }

    function nextClaimTime(address user) external view returns (uint256) {
        if (lastClaim[user] == 0) return 0;
        return lastClaim[user] + CLAIM_COOLDOWN;
    }
}
