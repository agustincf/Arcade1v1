// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {EscrowAleph} from "../src/EscrowAleph.sol";
import {DelegatingProxy, GasProbeUSDC} from "./ProxyUSDC.sol";

/// @notice La propiedad central del pago (AL-03), la misma que
///         `Escrow1v1.presupuesto.t.sol` prueba en el 1v1: una vez que `_pay`
///         acepta el gas de quien llama, el token recibe SIEMPRE exactamente
///         `PAY_GAS`, con cualquier gas de más. Acá una salida hace hasta 9
///         pagos (8 asientos y la plataforma), y vale para todos.
///
///         Cada escenario se arma en `setUp` y se mide desde una foto tomada al
///         empezar el test: así el token está FRÍO (EIP-2929), como en una
///         transacción real, que es cuando el CALL cuesta más. Se busca el gas
///         mínimo con el que la salida anda y se barre desde ahí (de a 1 unidad
///         con un pago; con 8 o 9, de a 7: si no, el test agota su propio gas).
abstract contract PresupuestoAlephBase is Test {
    uint256 constant PK = 0xA11CE;
    address arbiter;
    address owner = address(0xABCD);
    address platform = address(0xFEE5);
    uint256 constant STAKE = 2_000_000;
    uint64 constant GRACE = 30 minutes;
    bytes32 constant ID = keccak256("presupuesto-aleph");
    uint64 fundDl;
    uint64 playDl;
    EscrowAleph esc;
    GasProbeUSDC tok;
    address[] seats;
    bytes data;
    address[] cobran; // a quiénes les paga la salida que se mide

    function _armar(bool conProxy, uint16 fee, uint256 n) internal {
        arbiter = vm.addr(PK);
        fundDl = uint64(block.timestamp + 10 minutes);
        playDl = uint64(block.timestamp + 190 minutes);
        for (uint160 i = 1; i <= n; i++) seats.push(address(0x1000 + i));
        if (conProxy) tok = GasProbeUSDC(address(new DelegatingProxy(address(new GasProbeUSDC()))));
        else tok = new GasProbeUSDC();
        esc = new EscrowAleph(address(tok), arbiter, platform, fee, owner);
        vm.prank(owner);
        esc.setAllowedStake(STAKE, true);
    }

    function _depositan(uint256 cuantos) internal {
        bytes32 h = keccak256(abi.encode(seats));
        for (uint256 i = 0; i < cuantos; i++) {
            address who = seats[i];
            tok.mint(who, STAKE);
            vm.prank(who);
            IERC20(address(tok)).approve(address(esc), STAKE);
            bytes memory s = _sig(esc.seatDigest(ID, h, STAKE, fundDl, playDl, who));
            vm.prank(who);
            if (i == 0) esc.open(ID, seats, STAKE, fundDl, playDl, s);
            else esc.deposit(ID, s);
        }
    }

    /// `settle` en partes iguales, presentada por cualquiera.
    function _settleParejo(uint16 fee) internal {
        uint256 pot = STAKE * seats.length;
        uint256 net = pot - (pot * fee) / 10_000;
        uint256[] memory tabla = new uint256[](seats.length);
        for (uint256 i = 0; i < seats.length; i++) tabla[i] = net / seats.length;
        uint64 dl = playDl + GRACE;
        bytes memory s = _sig(esc.payoutDigest(ID, keccak256(abi.encode(seats, tabla)), dl));
        data = abi.encodeCall(EscrowAleph.settle, (ID, seats, tabla, dl, s));
        if (fee > 0) cobran.push(platform);
        for (uint256 i = 0; i < seats.length; i++) cobran.push(seats[i]);
    }

    function _sig(bytes32 d) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(PK, d);
        return abi.encodePacked(r, s, v);
    }

    /// El gas mínimo con el que la salida anda, desde la foto `snap`.
    function _minimo(uint256 snap) internal returns (uint256 lo) {
        lo = 50_000;
        uint256 hi = 4_000_000;
        while (lo < hi) {
            uint256 mid = (lo + hi) / 2;
            vm.revertToState(snap);
            (bool ok,) = address(esc).call{gas: mid}(data);
            if (ok) hi = mid;
            else lo = mid + 1;
        }
    }

    function _medir(uint256 paso) internal {
        uint256 snap = vm.snapshotState(); // acá el token está frío
        uint256 b = _minimo(snap);
        emit log_named_uint("gas minimo de la salida", b);
        uint256[] memory entrada = new uint256[](cobran.length);
        for (uint256 g = b - 100; g <= b + 3_500; g += paso) {
            vm.revertToState(snap);
            vm.prank(address(0xBAD)); // un tercero cualquiera
            (bool ok,) = address(esc).call{gas: g}(data);
            if (!ok) {
                assertLt(g, b, "con mas gas que el minimo, nunca revierte");
                continue;
            }
            for (uint256 i = 0; i < cobran.length; i++) {
                uint256 s = tok.seen(cobran[i]);
                assertEq(esc.owed(cobran[i]), 0, "un pago que entra en el presupuesto nunca se acredita");
                // Detrás de un proxy la implementación recibe 63/64 de lo que
                // recibió el proxy, menos lo que él gasta: ~97 % del presupuesto.
                assertGt(s, (uint256(300_000) * 97) / 100, "el token recibio casi todo su presupuesto");
                assertLe(s, 300_000, "y nunca mas que eso");
                if (entrada[i] == 0) entrada[i] = s;
                assertEq(s, entrada[i], "el gas que recibe el token no depende del de quien llama");
            }
        }
        vm.revertToState(snap);
    }
}

/// Un solo depósito que vuelve: el ÚNICO pago encuentra el token frío. Es el
/// peor caso del margen que pide `_pay`.
contract PresupuestoAlephRefundUnfunded is PresupuestoAlephBase {
    function setUp() public {
        _armar(false, 1500, 4);
        _depositan(1);
        vm.warp(uint256(fundDl) + 1);
        data = abi.encodeCall(EscrowAleph.refundUnfunded, (ID));
        cobran.push(seats[0]);
    }

    function test_ElTokenRecibeSiempreSuPresupuesto() public {
        _medir(1);
    }
}

/// Lo mismo detrás de un proxy como el del USDC real.
contract PresupuestoAlephRefundUnfundedConProxy is PresupuestoAlephBase {
    function setUp() public {
        _armar(true, 1500, 4);
        _depositan(1);
        vm.warp(uint256(fundDl) + 1);
        data = abi.encodeCall(EscrowAleph.refundUnfunded, (ID));
        cobran.push(seats[0]);
    }

    function test_ElTokenRecibeSiempreSuPresupuesto() public {
        _medir(1);
    }
}

/// La salida con más pagos: 8 asientos y la plataforma.
contract PresupuestoAlephSettleOcho is PresupuestoAlephBase {
    function setUp() public {
        _armar(true, 1500, 8);
        _depositan(8);
        _settleParejo(1500);
    }

    function test_ElTokenRecibeSiempreSuPresupuesto() public {
        _medir(7);
    }
}

/// Sin comisión (y sin polvo), la plataforma no cobra: el primer pago es a un
/// asiento y encuentra el token frío.
contract PresupuestoAlephSettleSinComision is PresupuestoAlephBase {
    function setUp() public {
        _armar(false, 0, 4);
        _depositan(4);
        _settleParejo(0);
    }

    function test_ElTokenRecibeSiempreSuPresupuesto() public {
        _medir(7);
    }
}

contract PresupuestoAlephRefundExpired is PresupuestoAlephBase {
    function setUp() public {
        _armar(false, 1500, 8);
        _depositan(8);
        vm.warp(uint256(playDl) + GRACE + 1);
        data = abi.encodeCall(EscrowAleph.refundExpired, (ID));
        for (uint256 i = 0; i < 8; i++) cobran.push(seats[i]);
    }

    function test_ElTokenRecibeSiempreSuPresupuesto() public {
        _medir(7);
    }
}
