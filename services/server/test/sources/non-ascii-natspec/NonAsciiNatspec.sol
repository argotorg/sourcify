// SPDX-License-Identifier: MIT
pragma solidity ^0.8.0;

/// @title Café
/// @notice It’s café time 😀
contract NonAsciiNatspec {
    uint256 public value;

    function set(uint256 newValue) external {
        value = newValue;
    }
}
