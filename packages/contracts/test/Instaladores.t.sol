// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Instalador1v1, InstaladorAleph} from "../script/Instaladores.sol";
import {Escrow1v1} from "../src/Escrow1v1.sol";
import {EscrowAleph} from "../src/EscrowAleph.sol";
import {MockUSDC} from "./MockUSDC.sol";

/// El deploy en una sola transacción: lo que deja hecho y quién manda después.
contract InstaladoresTest is Test {
    MockUSDC usdc;
    address arbiter = makeAddr("arbiter");
    address platform = makeAddr("platform");
    address safe = makeAddr("safe");
    address signer = makeAddr("signer");
    uint16 constant FEE = 1500;

    function setUp() public {
        usdc = new MockUSDC();
    }

    function _install1v1() internal returns (Instalador1v1 i, Escrow1v1 e) {
        vm.prank(signer);
        i = new Instalador1v1(address(usdc), arbiter, platform, FEE, safe);
        e = i.escrow();
    }

    function test_1v1_queda_configurado_y_con_la_safe_pendiente() public {
        (Instalador1v1 i, Escrow1v1 e) = _install1v1();
        assertEq(address(e.usdc()), address(usdc));
        assertEq(e.arbiter(), arbiter);
        assertEq(e.platformWallet(), platform);
        assertEq(e.feeBps(), FEE);
        assertTrue(e.allowedStake(1_000_000));
        assertTrue(e.allowedStake(2_000_000));
        assertTrue(e.allowedStake(5_000_000));
        assertTrue(e.allowedStake(10_000_000));
        assertFalse(e.allowedStake(3_000_000));
        assertEq(e.owner(), address(i));
        assertEq(e.pendingOwner(), safe);
        // deploy-mainnet.ts deduce la dirección del escrow así.
        assertEq(address(e), vm.computeCreateAddress(address(i), 1));
    }

    function test_aleph_queda_configurado_y_con_la_safe_pendiente() public {
        vm.prank(signer);
        InstaladorAleph i = new InstaladorAleph(address(usdc), arbiter, platform, FEE, safe);
        EscrowAleph e = i.escrow();
        assertEq(address(e.usdc()), address(usdc));
        assertEq(e.arbiter(), arbiter);
        assertEq(e.platformWallet(), platform);
        assertEq(e.feeBps(), FEE);
        assertTrue(e.allowedStake(2_000_000));
        assertFalse(e.allowedStake(1_000_000));
        assertEq(e.owner(), address(i));
        assertEq(e.pendingOwner(), safe);
        assertEq(address(e), vm.computeCreateAddress(address(i), 1));
        vm.prank(safe);
        e.acceptOwnership();
        assertEq(e.owner(), safe);
    }

    function test_la_safe_acepta_y_queda_mandando() public {
        (Instalador1v1 i, Escrow1v1 e) = _install1v1();
        vm.prank(safe);
        e.acceptOwnership();
        assertEq(e.owner(), safe);
        assertEq(e.pendingOwner(), address(0));
        vm.prank(safe);
        e.setAllowedStake(3_000_000, true);
        assertTrue(e.allowedStake(3_000_000));
        // El instalador ya no es nadie.
        vm.prank(address(i));
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, address(i)));
        e.setAllowedStake(3_000_000, false);
    }

    /// La cuenta que firma (la de MetaMask) no manda en ningún momento.
    function test_quien_firma_nunca_es_duenio() public {
        (, Escrow1v1 e) = _install1v1();
        bytes memory no = abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, signer);
        vm.startPrank(signer);
        vm.expectRevert(no);
        e.setArbiter(signer);
        vm.expectRevert(no);
        e.setPlatformWallet(signer);
        vm.expectRevert(no);
        e.transferOwnership(signer);
        vm.expectRevert(no);
        e.acceptOwnership();
        vm.stopPrank();
    }

    /// Un parámetro que el escrow rechaza tira abajo todo: no queda nada a medias.
    function test_todo_o_nada() public {
        address next = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        vm.expectRevert("bad wallet");
        new Instalador1v1(address(usdc), arbiter, address(usdc), FEE, safe);
        assertEq(next.code.length, 0);
        assertEq(vm.computeCreateAddress(next, 1).code.length, 0);
    }

    /// El escrow que crea el instalador es el mismo que se aprobó: adentro lleva
    /// su código de creación entero, sin un byte distinto.
    function test_lleva_adentro_el_escrow_compilado() public pure {
        assertTrue(_contains(type(Instalador1v1).creationCode, type(Escrow1v1).creationCode));
        assertTrue(_contains(type(InstaladorAleph).creationCode, type(EscrowAleph).creationCode));
        assertFalse(_contains(type(Instalador1v1).creationCode, type(EscrowAleph).creationCode));
    }

    function _contains(bytes memory hay, bytes memory needle) internal pure returns (bool found) {
        if (needle.length > hay.length) return false;
        bytes32 want = keccak256(needle);
        bytes32 head;
        assembly {
            head := mload(add(needle, 32))
        }
        uint256 last = hay.length - needle.length;
        for (uint256 i = 0; i <= last; i++) {
            bytes32 h;
            assembly {
                h := mload(add(add(hay, 32), i))
            }
            if (h != head) continue;
            bytes32 got;
            uint256 n = needle.length;
            assembly {
                got := keccak256(add(add(hay, 32), i), n)
            }
            if (got == want) return true;
        }
        return false;
    }
}
