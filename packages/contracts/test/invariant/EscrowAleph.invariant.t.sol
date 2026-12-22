// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {StdInvariant} from "forge-std/StdInvariant.sol";
import {EscrowAleph} from "../../src/EscrowAleph.sol";
import {ChaosUSDC} from "./ChaosUSDC.sol";
import {EscrowAlephHandler} from "./EscrowAlephHandler.sol";

/// @notice Invariantes de `EscrowAleph`: reglas que valen después de CUALQUIER
///         secuencia de operaciones. Mismo diseño que `Escrow1v1.invariant.t.sol`.
///
///         Pasada profunda: `FOUNDRY_PROFILE=deep forge test --match-path 'test/invariant/EscrowAleph*'`.
contract EscrowAlephInvariantTest is StdInvariant, Test {
    EscrowAleph escrow;
    ChaosUSDC usdc;
    EscrowAlephHandler handler;

    address owner = makeAddr("owner");
    address platformA = makeAddr("platformA");
    address platformB = makeAddr("platformB");
    address attacker = makeAddr("attacker");
    address[] players;

    function setUp() public {
        usdc = new ChaosUSDC();
        uint256 arbiterPk = 0xA11CE;
        escrow = new EscrowAleph(address(usdc), vm.addr(arbiterPk), platformA, 1500, owner);
        vm.startPrank(owner);
        escrow.setAllowedStake(1_000_000, true);
        escrow.setAllowedStake(2_000_000, true);
        escrow.setAllowedStake(3_333_333, true); // no divisible: deja polvo
        vm.stopPrank();
        for (uint256 i = 0; i < 10; i++) players.push(makeAddr(string.concat("p", vm.toString(i))));
        usdc.setBurn(players[3], 100_000); // uno caro, dentro del presupuesto (PAY_GAS)
        usdc.setBurn(players[7], 500_000); // y uno que no entra: siempre se acredita
        handler = new EscrowAlephHandler(escrow, usdc, arbiterPk, owner, platformA, platformB, players, attacker);

        bytes4[] memory selectors = new bytes4[](13);
        selectors[0] = EscrowAlephHandler.open.selector;
        selectors[1] = EscrowAlephHandler.deposit.selector;
        selectors[2] = EscrowAlephHandler.openAndFund.selector;
        selectors[3] = EscrowAlephHandler.settle.selector;
        selectors[4] = EscrowAlephHandler.refundUnfunded.selector;
        selectors[5] = EscrowAlephHandler.refundExpired.selector;
        selectors[6] = EscrowAlephHandler.cancel.selector;
        selectors[7] = EscrowAlephHandler.withdraw.selector;
        selectors[8] = EscrowAlephHandler.warp.selector;
        selectors[9] = EscrowAlephHandler.warpToDeadline.selector;
        selectors[10] = EscrowAlephHandler.attack.selector;
        selectors[11] = EscrowAlephHandler.chaos.selector;
        selectors[12] = EscrowAlephHandler.ownerAction.selector;
        targetContract(address(handler));
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    /// @notice CANARIO: el handler juega salas de verdad por todos los caminos.
    ///         Sin esto, unas invariantes en verde podrían no probar nada.
    function test_handlerExercisesEveryPath() public {
        uint256 r = 0xA1EF;
        for (uint256 i = 0; i < 1500; i++) {
            r = uint256(keccak256(abi.encode(r, i)));
            uint256 a = r >> 16;
            uint256 b = r >> 80;
            uint256 c = r >> 144;
            uint256 d = r >> 208;
            uint256 k = r % 13;
            if (k == 0) handler.open(a, b, c);
            else if (k == 1) handler.deposit(a, b);
            else if (k == 2) handler.openAndFund(a, b, c);
            else if (k == 3) handler.settle(a, b, c, d);
            else if (k == 4) handler.refundUnfunded(a, b, c);
            else if (k == 5) handler.refundExpired(a, b, c);
            else if (k == 6) handler.cancel(a, b % 2 == 0, c % 3 == 0);
            else if (k == 7) handler.withdraw(a, b % 2 == 0, c);
            else if (k == 8) handler.warp(a);
            else if (k == 9) handler.warpToDeadline(a, b);
            else if (k == 10) handler.attack(a, b, c);
            else if (k == 11) handler.chaos(a, b);
            else handler.ownerAction(a, b, c % 2 == 0);
        }
        emit log_named_uint("salas abiertas", handler.opens());
        emit log_named_uint("salas fondeadas", handler.funded());
        emit log_named_uint("liquidaciones", handler.settles());
        emit log_named_uint("reembolsos", handler.refunds());
        emit log_named_uint("cancelaciones", handler.cancels());
        emit log_named_uint("retiros", handler.withdrawals());
        emit log_named_uint("salidas con algun credito", handler.creditsSeen());
        emit log_named_uint("gas acotado que salio bien", handler.tightGasOk());
        assertGt(handler.funded(), 10, "salas fondeadas");
        assertGt(handler.settles(), 8, "liquidaciones");
        assertGt(handler.refunds(), 8, "reembolsos");
        assertGt(handler.cancels(), 3, "cancelaciones");
        assertGt(handler.withdrawals(), 2, "retiros");
        assertGt(handler.creditsSeen(), 5, "creditos");
        assertGt(handler.tightGasOk(), 3, "gas acotado");
        invariant_solvency();
        invariant_noViolations();
        invariant_creditsOnlyToPlayersAndPlatform();
        afterInvariant();
    }

    /// @notice SOLVENCIA: el saldo es exactamente lo depositado en salas vivas +
    ///         lo acreditado + lo que alguien mandó por fuera.
    function invariant_solvency() public view {
        uint256 owedSum = escrow.owed(platformA) + escrow.owed(platformB);
        for (uint256 i = 0; i < players.length; i++) owedSum += escrow.owed(players[i]);
        assertEq(
            usdc.balanceOf(address(escrow)),
            handler.ghostLocked() + owedSum + handler.ghostDonations(),
            "el saldo del escrow no cuadra"
        );
    }

    /// @notice Cada operación pagó lo que dicen las reglas, y nada que no debía
    ///         andar anduvo.
    function invariant_noViolations() public view {
        assertEq(handler.violations(), 0, handler.firstViolation());
    }

    /// @notice El estado de cada sala es el que dicen las reglas, y la lista, el
    ///         stake y los plazos no cambian nunca. Se mira al final de cada
    ///         secuencia y no en cada paso: recorre todas las salas (es lo que más
    ///         tarda) y un estado mal guardado sigue mal hasta el final.
    function _salasSegunLasReglas() internal view {
        uint256 n = handler.idsLength();
        for (uint256 i = 0; i < n; i++) {
            bytes32 id = handler.ids(i);
            EscrowAlephHandler.Ghost memory g = handler.ghostOf(id);
            (address[] memory s, uint256 st, uint8 count, uint64 f, uint64 pl, EscrowAleph.Status status) =
                escrow.roomOf(id);
            assertEq(uint8(status), uint8(g.status), "estado");
            assertEq(keccak256(abi.encode(s)), keccak256(abi.encode(g.seats)), "lista congelada");
            assertEq(st, g.stake, "stake");
            assertEq(f, g.fundDl, "plazo de fondeo");
            assertEq(pl, g.playDl, "plazo de juego");
            uint256 pagos;
            for (uint256 j = 0; j < s.length; j++) {
                bool pago = g.paidMask & (1 << j) != 0;
                assertEq(escrow.paid(id, s[j]), pago, "quien deposito");
                if (pago) pagos++;
            }
            assertEq(count, pagos, "cuantos depositaron");
            assertEq(escrow.depositors(id).length, pagos, "depositors");
        }
    }

    /// @notice La comisión de cada sala es la que regía al abrirla, cambie lo que
    ///         cambie el dueño después.
    function _comisionesCongeladas() internal view {
        uint256 n = handler.idsLength();
        for (uint256 i = 0; i < n; i++) {
            bytes32 id = handler.ids(i);
            assertEq(escrow.frozenFeeBpsOf(id), handler.ghostOf(id).feeBps, "comision congelada al abrir");
        }
    }

    function invariant_creditsOnlyToPlayersAndPlatform() public view {
        assertEq(escrow.owed(attacker), 0, "atacante");
        assertEq(escrow.owed(owner), 0, "dueno");
        assertEq(escrow.owed(handler.currentArbiter()), 0, "arbitro");
        assertEq(escrow.owed(address(escrow)), 0, "el propio escrow");
    }

    /// @notice NADA QUEDA TRABADO: al final de cada secuencia un tercero sin
    ///         permisos cierra todo y en el contrato queda solo lo donado.
    function afterInvariant() public {
        _salasSegunLasReglas();
        _comisionesCongeladas();
        handler.drainAll();
        _salasSegunLasReglas();
        assertEq(handler.violations(), 0, handler.firstViolation());
        assertEq(usdc.balanceOf(address(escrow)), handler.ghostDonations(), "quedo plata trabada en el escrow");
        assertEq(handler.ghostLocked(), 0, "quedaron salas sin cerrar");
    }
}
