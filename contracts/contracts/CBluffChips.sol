// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {ERC7984} from "@openzeppelin/confidential-contracts/token/ERC7984/ERC7984.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/**
 * @title CBluffChips ($CBLUFF)
 * @notice ERC-7984 confidential chip token for Bluff & Barrel and Market & Barrel.
 *         Balances and transfers are FHE-encrypted (euint64) so opponents cannot
 *         inspect your chip stack or bet sizes on-chain.
 */
contract CBluffChips is ERC7984, ZamaEthereumConfig, Ownable {
    uint64 public constant CLAIM_AMOUNT = 1_000_000_000; // 1,000 CBLUFF (6 decimals)
    uint256 public constant CLAIM_COOLDOWN = 1 hours;

    mapping(address => uint256) public lastClaim;

    event ChipsClaimed(address indexed user, uint256 timestamp);

    constructor()
        ERC7984("Bluff & Barrel Chips", "CBLUFF", "")
        Ownable(msg.sender)
    {}

    /**
     * @notice Free faucet: mints 1,000 confidential $CBLUFF to caller once per hour.
     */
    function claim() external {
        require(block.timestamp >= lastClaim[msg.sender] + CLAIM_COOLDOWN, "Claim cooldown active");
        lastClaim[msg.sender] = block.timestamp;
        _mint(msg.sender, FHE.asEuint64(CLAIM_AMOUNT));
        emit ChipsClaimed(msg.sender, block.timestamp);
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
