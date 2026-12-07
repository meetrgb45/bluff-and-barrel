// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {ERC2771Forwarder} from "@openzeppelin/contracts/metatx/ERC2771Forwarder.sol";

/**
 * @title BluffForwarder
 * @notice OpenZeppelin ERC-2771 trusted forwarder enabling gasless Guest Mode
 *         across Bluff & Barrel, Market & Barrel, and $CBLUFF.
 */
contract BluffForwarder is ERC2771Forwarder {
    constructor() ERC2771Forwarder("BluffAndBarrel") {}
}
