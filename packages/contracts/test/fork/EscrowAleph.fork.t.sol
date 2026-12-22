// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console2} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {EscrowAleph} from "../../src/EscrowAleph.sol";
import {IFiatToken} from "./Escrow1v1.fork.t.sol";

/// @notice Lo que comparten las pruebas de `EscrowAleph` contra el USDC REAL de
///         Circle, en una copia local de Base mainnet. Se saltean sin RPC:
///
///   BASE_RPC_URL=https://mainnet.base.org forge test --match-path 'test/fork/*'
///
///         Mismo bloque fijo que las del 1v1 (51.972.000). La sala es la más
///         grande que se puede armar: 8 asientos.
abstract contract EscrowAlephForkBase is Test {
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    uint256 constant ARB_PK = 0xA11CE;
    uint64 constant GRACE = 30 minutes;
    uint256 constant STAKE = 2_000_000;
    uint256 constant N = 8;
    uint256 constant POT = STAKE * N; // 16 USDC
    uint16 constant FEE = 1500;
    uint256 constant FEE_AMT = (POT * FEE) / 10_000; // 2,4 USDC
    uint256 constant PARTE = (POT - FEE_AMT) / N; // 1,7 USDC a cada uno
    bytes32 constant ID = keccak256("fork-sala");

    EscrowAleph esc;
    IERC20 usdc = IERC20(USDC);
    IFiatToken fiat = IFiatToken(USDC);
    address owner = address(0x5AFE);
    address platform = makeAddr("platform-aleph");
    address[] seats;
    uint256[] tabla;
    uint64 fundDl;
    uint64 playDl;
    bool forked;

    /// Copia de Base, contrato desplegado y una sala de 8 ya fondeada.
    function _armar() internal {
        string memory rpc = vm.envOr("BASE_RPC_URL", string(""));
        if (bytes(rpc).length == 0) return;
        vm.createSelectFork(rpc, vm.envOr("FORK_BLOCK", uint256(51_972_000)));
        forked = true;
        esc = new EscrowAleph(USDC, vm.addr(ARB_PK), platform, FEE, owner);
        vm.prank(owner);
        esc.setAllowedStake(STAKE, true);
        fundDl = uint64(block.timestamp + 10 minutes);
        playDl = uint64(block.timestamp + 10 minutes + 3 hours);
        for (uint256 i = 0; i < N; i++) {
            seats.push(makeAddr(string.concat("asiento-", vm.toString(i))));
            tabla.push(PARTE);
        }
        for (uint256 i = 0; i < N; i++) {
            deal(USDC, seats[i], STAKE);
            vm.prank(seats[i]);
            usdc.approve(address(esc), STAKE);
            bytes memory pase =
                _firmar(esc.seatDigest(ID, keccak256(abi.encode(seats)), STAKE, fundDl, playDl, seats[i]));
            vm.prank(seats[i]);
            if (i == 0) esc.open(ID, seats, STAKE, fundDl, playDl, pase);
            else esc.deposit(ID, pase);
        }
    }

    modifier onFork() {
        if (!forked) vm.skip(true);
        _;
    }

    function _settleData() internal view returns (bytes memory) {
        uint64 dl = playDl + GRACE;
        bytes memory sig = _firmar(esc.payoutDigest(ID, keccak256(abi.encode(seats, tabla)), dl));
        return abi.encodeCall(EscrowAleph.settle, (ID, seats, tabla, dl, sig));
    }

    function _settle() internal {
        (bool ok, bytes memory ret) = address(esc).call(_settleData());
        assertTrue(ok, string(ret));
    }

    function _firmar(bytes32 d) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ARB_PK, d);
        return abi.encodePacked(r, s, v);
    }

    /// Búsqueda binaria del gas mínimo con el que `data` sale bien.
    function _gasMinimo(bytes memory data) internal returns (uint256 lo) {
        uint256 snap = vm.snapshotState();
        uint256 hi = 5_000_000;
        lo = 100_000;
        while (lo < hi) {
            uint256 mid = (lo + hi) / 2;
            vm.revertToState(snap);
            (bool ok,) = address(esc).call{gas: mid}(data);
            if (ok) hi = mid;
            else lo = mid + 1;
        }
        vm.revertToState(snap);
    }
}

contract EscrowAlephForkTest is EscrowAlephForkBase {
    function setUp() public {
        _armar();
    }

    function test_Fork_CaminoFelizDeOcho() public onFork {
        _settle();
        for (uint256 i = 0; i < N; i++) assertEq(usdc.balanceOf(seats[i]), PARTE);
        assertEq(usdc.balanceOf(platform), FEE_AMT);
        assertEq(usdc.balanceOf(address(esc)), 0);
    }

    function test_Fork_UnAsientoEnLaBlacklistNoFrenaALosOtrosSiete() public onFork {
        _blacklist(seats[3]);
        _settle();
        assertEq(esc.owed(seats[3]), PARTE, "queda acreditado");
        for (uint256 i = 0; i < N; i++) {
            if (i != 3) assertEq(usdc.balanceOf(seats[i]), PARTE);
        }
        vm.expectRevert(); // "Blacklistable: account is blacklisted"
        esc.withdrawFor(seats[3]);
        vm.prank(fiat.blacklister());
        fiat.unBlacklist(seats[3]);
        esc.withdrawFor(seats[3]);
        assertEq(usdc.balanceOf(seats[3]), PARTE);
        assertEq(usdc.balanceOf(address(esc)), 0);
    }

    function test_Fork_ReembolsoConUnoEnLaBlacklistLePagaALosDemas() public onFork {
        _blacklist(seats[0]);
        vm.warp(uint256(playDl) + GRACE + 1);
        esc.refundExpired(ID);
        assertEq(esc.owed(seats[0]), STAKE);
        for (uint256 i = 1; i < N; i++) assertEq(usdc.balanceOf(seats[i]), STAKE);
    }

    function test_Fork_ConElUsdcEnPausaTodoSeAcreditaYDespuesSeEntrega() public onFork {
        vm.prank(fiat.pauser());
        fiat.pause();
        _settle();
        for (uint256 i = 0; i < N; i++) assertEq(esc.owed(seats[i]), PARTE);
        assertEq(esc.owed(platform), FEE_AMT);
        vm.prank(fiat.pauser());
        fiat.unpause();
        for (uint256 i = 0; i < N; i++) esc.withdrawFor(seats[i]);
        esc.withdrawFor(platform);
        assertEq(usdc.balanceOf(address(esc)), 0);
    }

    /// Circle bloquea al ESCROW: nada se pierde, todo fluye apenas lo liberan.
    /// (Riesgo aceptado, igual que en el 1v1: confiar en Circle.)
    function test_Fork_EscrowEnLaBlacklist() public onFork {
        _blacklist(address(esc));
        _settle();
        for (uint256 i = 0; i < N; i++) assertEq(esc.owed(seats[i]), PARTE);
        vm.prank(fiat.blacklister());
        fiat.unBlacklist(address(esc));
        for (uint256 i = 0; i < N; i++) esc.withdrawFor(seats[i]);
        esc.withdrawFor(platform);
        assertEq(usdc.balanceOf(address(esc)), 0);
    }

    /// AL-03 con el USDC de hoy: un tercero prueba cada límite de gas y nunca
    /// consigue dejar un pago sano como crédito. O revierte, o paga entero.
    function test_Fork_BarridoDeGasDelSettle() public onFork {
        (uint256 ok, uint256 rev) = _barrido(_settleData(), 150_000, 1_200_000, 2_000);
        console2.log("settle de 8: sale bien / revierte", ok, rev);
        assertGt(ok, 0);
        assertGt(rev, 0);
    }

    function test_Fork_BarridoDeGasDelReembolso() public onFork {
        vm.warp(uint256(playDl) + GRACE + 1);
        (uint256 ok, uint256 rev) = _barrido(abi.encodeCall(EscrowAleph.refundExpired, (ID)), 150_000, 1_200_000, 2_000);
        console2.log("refundExpired de 8: sale bien / revierte", ok, rev);
        assertGt(ok, 0);
        assertGt(rev, 0);
    }

    function _barrido(bytes memory data, uint256 lo, uint256 hi, uint256 paso)
        internal
        returns (uint256 ok, uint256 rev)
    {
        uint256 snap = vm.snapshotState();
        for (uint256 g = lo; g <= hi; g += paso) {
            vm.revertToState(snap);
            vm.prank(address(0xBAD)); // cualquiera
            (bool success,) = address(esc).call{gas: g}(data);
            if (!success) {
                assertEq(ok, 0, "con mas gas nunca vuelve a revertir");
                rev++;
                continue;
            }
            ok++;
            uint256 creditos = esc.owed(platform);
            for (uint256 i = 0; i < N; i++) creditos += esc.owed(seats[i]);
            assertEq(creditos, 0, "credito forzado con el USDC real");
        }
        vm.revertToState(snap);
    }

    function _blacklist(address a) internal {
        vm.prank(fiat.blacklister());
        fiat.blacklist(a);
    }
}

/// @notice Lo que cuesta cerrar una sala de 8 de VERDAD: la sala se arma en
///         `setUp`, así el test arranca con el USDC frío (EIP-2929), como una
///         transacción real.
contract EscrowAlephForkFrioTest is EscrowAlephForkBase {
    function setUp() public {
        _armar();
    }

    /// Lo que hay que ofrecer, no lo que se gasta: el último pago exige tener
    /// entero su presupuesto (`PAY_GAS`), y lo que el USDC no usa vuelve. Sin
    /// contar los 21.000 de la transacción ni el calldata.
    function test_Fork_ElSettleDeOchoPideMenosDe650kDeGas() public onFork {
        uint256 g = _gasMinimo(_settleData());
        console2.log("gas minimo de un settle de 8 asientos (frio):", g);
        assertLt(g, 650_000);
        (bool ok, bytes memory ret) = address(esc).call(_settleData());
        assertTrue(ok, string(ret));
        console2.log("y gasta:", vm.lastCallGas().gasTotalUsed);
    }
}
