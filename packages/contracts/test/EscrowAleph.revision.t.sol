// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {EscrowAleph} from "../src/EscrowAleph.sol";
import {MockUSDC} from "./MockUSDC.sol";
import {DelegatingProxy, HungryImpl, AllGasRejectUSDC, ReturnBombUSDC} from "./ProxyUSDC.sol";

/// @notice La revisión de EscrowAleph (2026-12-21), en tests. Informe:
///         docs/auditorias/2026-12-21-revision-escrow-aleph.md.
///
///         Los `test_AL0x_*` son los hallazgos, ya arreglados: exigen el
///         comportamiento corregido y fallan con el contrato de antes. Son los
///         mismos arreglos que `Escrow1v1` recibió en octubre (el modelo es
///         `Escrow1v1.preauditoria.t.sol`).
///
///         Los `test_Vale_*` son propiedades que la revisión atacó y resisten.
contract EscrowAlephRevisionTest is Test {
    uint256 constant ARB_PK = 0xA11CE;
    uint256 constant STAKE = 2_000_000; // la mesa de 2 USDC
    uint16 constant FEE = 1500;
    uint64 constant GRACE = 30 minutes;
    uint256 constant N = 4;
    uint256 constant POT = STAKE * N; // 8 USDC
    uint256 constant NET = POT - (POT * FEE) / 10_000; // 6,8 USDC

    address owner = address(0xABCD);
    address platform = address(0xFEE5);
    address extrano = address(0xBEEF); // cualquiera, sin ningún permiso
    address arbiter;
    address[] seats;
    bytes32 constant ID = keccak256("sala-revision");
    uint64 fundDl;
    uint64 playDl;

    function setUp() public {
        arbiter = vm.addr(ARB_PK);
        for (uint160 i = 1; i <= N; i++) seats.push(address(0x1000 + i));
        fundDl = uint64(block.timestamp + 10 minutes);
        playDl = uint64(block.timestamp + 10 minutes + 3 hours);
    }

    // ===================================================================== //
    // AL-01. La comisión queda congelada al abrir la sala                     //
    // ===================================================================== //
    // Antes `settle` calculaba el neto con el `feeBps` del momento: si el dueño
    // la cambiaba con la sala en juego, la tabla ya firmada daba "bad sum" y,
    // pasada la gracia, el premio terminaba en reembolso.

    function test_AL01_CambiarLaComisionNoTocaUnaSalaYaAbierta() public {
        (EscrowAleph esc, MockUSDC tok) = _fondeada();
        (uint256[] memory tabla, uint64 dl, bytes memory sig) = _tablaFirmada(esc);
        assertEq(tabla[0], NET, "seats[0] gano todo");
        uint256 snap = vm.snapshotState();

        // Ni subirla, ni bajarla, ni sacarla.
        uint16[4] memory nuevas = [uint16(0), uint16(1400), uint16(1600), uint16(2000)];
        for (uint256 i = 0; i < nuevas.length; i++) {
            vm.revertToState(snap);
            vm.prank(owner);
            esc.setFeeBps(nuevas[i]);
            esc.settle(ID, seats, tabla, dl, sig);
            assertEq(tok.balanceOf(seats[0]), NET, "cobra con la comision con la que entro (15%)");
            assertEq(tok.balanceOf(platform), POT - NET, "y la plataforma, la misma");
        }
    }

    /// Una tabla armada con la comisión nueva no sirve para una sala vieja: el
    /// árbitro tiene que leer la congelada (`frozenFeeBpsOf`).
    function test_AL01_LaTablaConLaComisionNuevaNoSirveEnUnaSalaVieja() public {
        (EscrowAleph esc,) = _fondeada();
        vm.prank(owner);
        esc.setFeeBps(2000);
        uint256[] memory tabla = _todoPara(0, POT - (POT * 2000) / 10_000);
        uint64 dl = uint64(block.timestamp + 15 minutes);
        bytes memory sig = _payout(esc, tabla, dl);
        vm.expectRevert(bytes("bad sum"));
        esc.settle(ID, seats, tabla, dl, sig);
        assertEq(esc.frozenFeeBpsOf(ID), FEE, "la que vale es la de cuando se abrio");
    }

    /// Se congela al ABRIR, no al completarse: todos los asientos juegan con la
    /// comisión que regía cuando entró el primero.
    function test_AL01_SeCongelaAlAbrirYNoAlCompletarse() public {
        MockUSDC tok = new MockUSDC();
        EscrowAleph esc = _deploy(address(tok));
        _abrir(esc, address(tok));
        vm.prank(owner);
        esc.setFeeBps(2000); // en el medio del fondeo
        for (uint256 i = 1; i < N; i++) _depositar(esc, address(tok), i);
        assertEq(esc.frozenFeeBpsOf(ID), FEE);
        uint256[] memory tabla = _todoPara(0, NET);
        uint64 dl = uint64(block.timestamp + 15 minutes);
        esc.settle(ID, seats, tabla, dl, _payout(esc, tabla, dl));
        assertEq(tok.balanceOf(seats[0]), NET);
    }

    function test_AL01_LaComisionNuevaRigeEnLasSalasQueSeAbranDespues() public {
        MockUSDC tok = new MockUSDC();
        EscrowAleph esc = _deploy(address(tok));
        assertEq(esc.frozenFeeBpsOf(ID), 0, "una sala que no existe");
        vm.prank(owner);
        esc.setFeeBps(2000);
        _fondear(esc, address(tok));
        assertEq(esc.frozenFeeBpsOf(ID), 2000);
        uint256 net20 = POT - (POT * 2000) / 10_000;
        uint256[] memory tabla = _todoPara(0, net20);
        uint64 dl = uint64(block.timestamp + 15 minutes);
        esc.settle(ID, seats, tabla, dl, _payout(esc, tabla, dl));
        assertEq(tok.balanceOf(seats[0]), net20);
    }

    // ===================================================================== //
    // AL-02. La tabla firmada no sobrevive a la apertura del reembolso        //
    // ===================================================================== //
    // Es F-03 del 1v1. Antes el contrato no comparaba el vencimiento con
    // `playDeadline + REFUND_GRACE`: si el árbitro firmaba tarde, valían a la
    // vez el pago y el reembolso, y quien perdió podía adelantarse.

    function test_AL02_SettleRechazaUnaTablaQueVenceDespuesDelReembolso() public {
        (EscrowAleph esc,) = _fondeada();
        uint256[] memory tabla = _todoPara(0, NET);
        uint64 tarde = playDl + GRACE + 1;
        bytes memory sig = _payout(esc, tabla, tarde);
        vm.expectRevert(bytes("deadline too late"));
        esc.settle(ID, seats, tabla, tarde, sig);
        // Ni siquiera en un segundo en que la firma "todavía valdría".
        vm.warp(uint256(playDl) + GRACE);
        vm.expectRevert(bytes("deadline too late"));
        esc.settle(ID, seats, tabla, tarde, sig);
    }

    function testFuzz_AL02_NingunVencimientoPasaElTope(uint64 dl) public {
        (EscrowAleph esc,) = _fondeada();
        dl = uint64(bound(dl, uint256(playDl) + GRACE + 1, type(uint64).max));
        uint256[] memory tabla = _todoPara(0, NET);
        bytes memory sig = _payout(esc, tabla, dl);
        vm.expectRevert(bytes("deadline too late"));
        esc.settle(ID, seats, tabla, dl, sig);
        assertEq(uint8(_status(esc)), uint8(EscrowAleph.Status.Funded));
    }

    /// En el último segundo de la gracia vale el pago y no el reembolso; un
    /// segundo después, al revés. Nunca los dos.
    function test_AL02_PagoYReembolsoNuncaValenALaVez() public {
        (EscrowAleph esc, MockUSDC tok) = _fondeada();
        uint256[] memory tabla = _todoPara(0, NET);
        uint64 dl = playDl + GRACE; // el vencimiento más largo que se acepta
        bytes memory sig = _payout(esc, tabla, dl);
        vm.warp(dl);
        uint256 snap = vm.snapshotState();

        vm.prank(seats[1]); // perdió
        vm.expectRevert(bytes("not expired"));
        esc.refundExpired(ID);
        esc.settle(ID, seats, tabla, dl, sig);
        assertEq(tok.balanceOf(seats[0]), NET);

        vm.revertToState(snap);
        vm.warp(uint256(dl) + 1);
        vm.expectRevert(bytes("payout expired"));
        esc.settle(ID, seats, tabla, dl, sig);
        esc.refundExpired(ID);
        assertEq(tok.balanceOf(seats[1]), STAKE);
    }

    // ===================================================================== //
    // AL-03. Cada pago le da al USDC un presupuesto fijo de gas               //
    // ===================================================================== //
    // Es F-01 y RT3-01 del 1v1. La guarda anterior (1/63 del gas previo) no
    // valía detrás de un proxy como el del USDC: con un transfer caro, quien
    // llamaba elegía si el pago de otro se pagaba o quedaba acreditado.

    function test_AL03_PayGasEsPublicoYDeja7xDeMargen() public {
        EscrowAleph esc = _deploy(address(new MockUSDC()));
        assertEq(esc.PAY_GAS(), 300_000);
        // Medido contra el USDC real (test/fork/): ~41k a una dirección nueva.
        assertGe(esc.PAY_GAS(), 7 * 41_060);
    }

    function test_AL03_UnPagoQueEntraEnElPresupuestoSeCobraConCualquierGas() public {
        (EscrowAleph esc, HungryImpl tok) = _fondeadaDetrasDeProxy();
        tok.setHungry(seats[0], 150_000);
        (uint256 pagados, uint256 acreditados) = _barrido(esc, 100_000, 2_000_000, 10_000);
        assertGt(pagados, 0);
        assertEq(acreditados, 0, "nadie fuerza un credito eligiendo el gas");
    }

    /// Un USDC futuro que no entra en el presupuesto se acredita SIEMPRE, con
    /// el gas que sea: no lo decide quien llama. Y no se pierde.
    function test_AL03_UnPagoFueraDelPresupuestoSeAcreditaSiempreYSeCobraConWithdraw() public {
        (EscrowAleph esc, HungryImpl tok) = _fondeadaDetrasDeProxy();
        tok.setHungry(seats[0], 900_000);
        (uint256 pagados, uint256 acreditados) = _barrido(esc, 200_000, 3_000_000, 10_000);
        assertEq(pagados, 0, "nunca lo empuja");
        assertGt(acreditados, 0, "credito determinista, no forzado");

        (uint256[] memory tabla, uint64 dl, bytes memory sig) = _tablaFirmada(esc);
        esc.settle(ID, seats, tabla, dl, sig);
        assertEq(esc.owed(seats[0]), NET);
        esc.withdrawFor(seats[0]); // withdraw no tiene tope de gas
        assertEq(tok.balanceOf(seats[0]), NET);
    }

    function test_AL03_ConGasDeMenosRevierteEnteroYSinTocarNada() public {
        (EscrowAleph esc, MockUSDC tok) = _fondeada();
        (uint256[] memory tabla, uint64 dl, bytes memory sig) = _tablaFirmada(esc);
        bytes memory data = abi.encodeCall(EscrowAleph.settle, (ID, seats, tabla, dl, sig));
        (bool ok, bytes memory ret) = address(esc).call{gas: 200_000}(data);
        assertFalse(ok);
        assertEq(keccak256(ret), keccak256(abi.encodeWithSignature("Error(string)", "insufficient gas")));
        assertEq(uint8(_status(esc)), uint8(EscrowAleph.Status.Funded), "la sala sigue lista");
        assertEq(tok.balanceOf(address(esc)), POT, "nada salio");
    }

    /// Slither (return-bomb): el escrow copia a lo sumo 32 bytes de la respuesta
    /// del token. Una respuesta enorme la paga el token, no quien llama.
    function test_AL03_UnaRespuestaEnormeDelTokenNoLaPagaQuienLlama() public {
        (EscrowAleph normal,) = _fondeada();
        (uint256[] memory tabla, uint64 dl, bytes memory sig) = _tablaFirmada(normal);
        uint256 g0 = gasleft();
        normal.settle(ID, seats, tabla, dl, sig);
        uint256 gasNormal = g0 - gasleft();

        ReturnBombUSDC tok = new ReturnBombUSDC();
        EscrowAleph esc = _deploy(address(tok));
        _fondear(esc, address(tok));
        (tabla, dl, sig) = _tablaFirmada(esc);
        g0 = gasleft();
        esc.settle(ID, seats, tabla, dl, sig);
        uint256 gasBomba = g0 - gasleft();
        assertEq(tok.balanceOf(seats[0]), NET, "pago bien (la primera palabra es true)");
        // Dos pagos (la comisión y el premio): generar cada respuesta de 250 KB
        // le cuesta al token ~140k; copiarla costaría otro tanto.
        assertLt(gasBomba, gasNormal + 2 * 160_000, "copiar la respuesta no la paga quien llama");
    }

    // ===================================================================== //
    // AL-04. Un rechazo que quema todo el gas no traba la sala                 //
    // ===================================================================== //
    // Es F-02 del 1v1, y acá pesaba más: arrastraba a los otros 3 a 7 asientos.
    // Ninguna salida que le pagara al asiento rechazado andaba con ningún gas.

    function test_AL04_UnRechazoQueQuemaElGasSeAcreditaYLosDemasCobran() public {
        AllGasRejectUSDC tok = new AllGasRejectUSDC();
        EscrowAleph esc = _deploy(address(tok));
        _fondear(esc, address(tok));
        tok.flag(seats[3], true);
        uint256 snap = vm.snapshotState();

        uint256[] memory tabla = _enPartesIguales();
        uint64 dl = uint64(block.timestamp + 15 minutes);
        esc.settle(ID, seats, tabla, dl, _payout(esc, tabla, dl));
        for (uint256 i = 0; i < 3; i++) assertEq(tok.balanceOf(seats[i]), NET / N, "cobra su parte");
        assertEq(esc.owed(seats[3]), NET / N, "el rechazado queda acreditado");
        assertEq(tok.balanceOf(platform), POT - NET, "la comision se cobra igual");

        vm.revertToState(snap);
        vm.prank(arbiter);
        esc.cancelRoom(ID);
        _reembolsadaMenosElUltimo(esc, tok);

        vm.revertToState(snap);
        vm.warp(uint256(playDl) + GRACE + 1);
        esc.refundExpired(ID);
        _reembolsadaMenosElUltimo(esc, tok);
    }

    function _reembolsadaMenosElUltimo(EscrowAleph esc, MockUSDC tok) internal view {
        for (uint256 i = 0; i < 3; i++) assertEq(tok.balanceOf(seats[i]), STAKE, "recupera lo suyo");
        assertEq(esc.owed(seats[3]), STAKE, "el rechazado queda acreditado");
    }

    // ===================================================================== //
    // AL-05. Una sala no dura más que MAX_ROOM_DURATION                        //
    // ===================================================================== //
    // Es F-04 del 1v1. Un pase mal firmado (un bug, una variable con un cero de
    // más, una llave filtrada) podía poner plazos de años, y solo el árbitro o
    // el dueño lo destrababan.

    function test_AL05_OpenRechazaUnaSalaMasLargaQueElTope() public {
        MockUSDC tok = new MockUSDC();
        EscrowAleph esc = _deploy(address(tok));
        assertEq(esc.MAX_ROOM_DURATION(), 2 days);
        uint64[2] memory lejos = [uint64(block.timestamp + 2 days + 1), type(uint64).max];
        for (uint256 i = 0; i < lejos.length; i++) {
            playDl = lejos[i];
            _saldo(esc, address(tok), seats[0]);
            bytes memory pase = _seat(esc, seats, seats[0]);
            vm.prank(seats[0]);
            vm.expectRevert(bytes("deadlines too far"));
            esc.open(ID, seats, STAKE, fundDl, playDl, pase);
        }
    }

    /// Lo peor que puede hacer un pase mal firmado: trabar los depósitos hasta
    /// el tope más la gracia. Después, cualquiera los devuelve.
    function test_AL05_ElPeorPaseTrabaComoMuchoElTopeMasLaGracia() public {
        MockUSDC tok = new MockUSDC();
        EscrowAleph esc = _deploy(address(tok));
        playDl = uint64(block.timestamp + 2 days);
        _fondear(esc, address(tok));
        vm.warp(uint256(playDl) + GRACE + 1);
        vm.prank(extrano);
        esc.refundExpired(ID);
        for (uint256 i = 0; i < N; i++) assertEq(tok.balanceOf(seats[i]), STAKE);
    }

    // ===================================================================== //
    // AL-06. La wallet de la plataforma no puede ser el escrow ni el USDC      //
    // ===================================================================== //
    // Es F-06 del 1v1: la comisión quedaba varada.

    function test_AL06_ElConstructorRechazaElPropioEscrowYElToken() public {
        MockUSDC tok = new MockUSDC();
        address futuro = vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
        vm.expectRevert(bytes("bad wallet"));
        new EscrowAleph(address(tok), arbiter, futuro, FEE, owner);
        vm.expectRevert(bytes("bad wallet"));
        new EscrowAleph(address(tok), arbiter, address(tok), FEE, owner);
    }

    function test_AL06_SetPlatformWalletRechazaElEscrowYElToken() public {
        MockUSDC tok = new MockUSDC();
        EscrowAleph esc = _deploy(address(tok));
        vm.startPrank(owner);
        vm.expectRevert(bytes("bad wallet"));
        esc.setPlatformWallet(address(esc));
        vm.expectRevert(bytes("bad wallet"));
        esc.setPlatformWallet(address(tok));
        esc.setPlatformWallet(address(0xFEE6)); // una wallet normal, sí
        vm.stopPrank();
        assertEq(esc.platformWallet(), address(0xFEE6));
    }

    // ===================================================================== //
    // AL-07. Higiene                                                           //
    // ===================================================================== //

    function test_AL07_UnaMesaDeCeroSeRechaza() public {
        EscrowAleph esc = _deploy(address(new MockUSDC()));
        vm.prank(owner);
        vm.expectRevert(bytes("zero stake"));
        esc.setAllowedStake(0, true);
    }

    /// La configuración inicial queda en los logs, igual que cada cambio: un
    /// indexador reconstruye quién cobra la comisión desde los eventos.
    function test_AL07_ElConstructorDejaLaConfiguracionEnLosEventos() public {
        MockUSDC tok = new MockUSDC();
        vm.recordLogs();
        EscrowAleph esc = new EscrowAleph(address(tok), arbiter, platform, FEE, owner);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool vioArbitro;
        bool vioWallet;
        bool vioComision;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter != address(esc)) continue;
            bytes32 t0 = logs[i].topics[0];
            if (t0 == keccak256("ArbiterUpdated(address)")) {
                vioArbitro = address(uint160(uint256(logs[i].topics[1]))) == arbiter;
            } else if (t0 == keccak256("PlatformWalletUpdated(address)")) {
                vioWallet = address(uint160(uint256(logs[i].topics[1]))) == platform;
            } else if (t0 == keccak256("FeeUpdated(uint16)")) {
                vioComision = abi.decode(logs[i].data, (uint16)) == FEE;
            }
        }
        assertTrue(vioArbitro && vioWallet && vioComision, "arbitro, wallet y comision iniciales");
    }

    /// El asiento va indexado: los depósitos de una dirección se filtran por
    /// tópico, sin leer storage.
    function test_AL07_ElAsientoVaIndexadoEnElEventoDeDeposito() public {
        MockUSDC tok = new MockUSDC();
        EscrowAleph esc = _deploy(address(tok));
        vm.recordLogs();
        _fondear(esc, address(tok));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 vistos;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] != keccak256("Deposited(bytes32,address)")) continue;
            assertEq(logs[i].topics.length, 3, "id y asiento van por topico");
            assertEq(logs[i].topics[1], ID);
            assertEq(address(uint160(uint256(logs[i].topics[2]))), seats[vistos]);
            vistos++;
        }
        assertEq(vistos, N, "uno por asiento");
    }

    // ===================================================================== //
    // Lo que la revisión atacó y resiste                                      //
    // ===================================================================== //

    /// Con la llave del árbitro en la mano, nadie de afuera saca un centavo de
    /// una sala ajena: ni como asiento de la tabla, ni sentándose en ella. (En
    /// el 1v1 una llave filtrada sí toma las partidas ABIERTAS; acá no, porque
    /// la lista completa queda congelada al abrir.)
    function test_Vale_UnaLlaveFiltradaNoSacaPlataDeUnaSalaAjena() public {
        MockUSDC tok = new MockUSDC();
        EscrowAleph esc = _deploy(address(tok));
        _abrir(esc, address(tok));
        address ladron = address(0x7777);
        tok.mint(ladron, STAKE);
        vm.prank(ladron);
        tok.approve(address(esc), STAKE);

        // Se firma un pase para la sala abierta, con la lista verdadera.
        bytes memory pase = _seat(esc, seats, ladron);
        vm.prank(ladron);
        vm.expectRevert(bytes("not a seat"));
        esc.deposit(ID, pase);

        // Se firma un pase con una lista que lo incluye.
        address[] memory otra = _copia();
        otra[3] = ladron;
        pase = _seat(esc, otra, ladron);
        vm.prank(ladron);
        vm.expectRevert(bytes("bad seat"));
        esc.deposit(ID, pase);

        // Sala llena: se firma una tabla que lo incluye.
        for (uint256 i = 1; i < N; i++) _depositar(esc, address(tok), i);
        uint256[] memory tabla = _todoPara(3, NET);
        uint64 dl = uint64(block.timestamp + 15 minutes);
        bytes memory sig = _firmar(esc.payoutDigest(ID, keccak256(abi.encode(otra, tabla)), dl));
        vm.expectRevert(bytes("bad seat"));
        esc.settle(ID, otra, tabla, dl, sig);
        assertEq(tok.balanceOf(address(esc)), POT);
    }

    /// RIESGO ACEPTADO: lo que sí puede hacer una llave filtrada es repartir mal
    /// ENTRE los asientos de una sala. El daño por sala tiene tope: el pozo.
    function test_RiesgoAceptado_UnaLlaveFiltradaReparteMalEntreLosAsientos() public {
        (EscrowAleph esc, MockUSDC tok) = _fondeada();
        uint256[] memory tabla = _todoPara(2, NET);
        uint64 dl = uint64(block.timestamp + 15 minutes);
        bytes memory sig = _payout(esc, tabla, dl);
        vm.prank(seats[2]);
        esc.settle(ID, seats, tabla, dl, sig);
        assertEq(tok.balanceOf(seats[2]), NET);
    }

    /// Ni el árbitro puede inflar lo que cobra la plataforma: la comisión más
    /// menos de N micro-USDC de polvo.
    function testFuzz_Vale_LaPlataformaNuncaCobraMasQueLaComisionYElPolvo(uint256 falta) public {
        (EscrowAleph esc, MockUSDC tok) = _fondeada();
        falta = bound(falta, 0, NET);
        uint256[] memory tabla = _todoPara(0, NET - falta);
        uint64 dl = uint64(block.timestamp + 15 minutes);
        bytes memory sig = _payout(esc, tabla, dl);
        if (falta >= N) vm.expectRevert(bytes("bad sum"));
        esc.settle(ID, seats, tabla, dl, sig);
        if (falta < N) assertEq(tok.balanceOf(platform), POT - NET + falta);
    }

    /// Las firmas atan el contrato: ni un pase ni una tabla de un despliegue
    /// valen en otro con la misma sala (testnet y mainnet, o un redespliegue).
    function test_Vale_LasFirmasNoSirvenEnOtroDespliegue() public {
        (EscrowAleph viejo, MockUSDC tok) = _fondeada();
        EscrowAleph nuevo = _deploy(address(tok));
        bytes memory pase = _seat(viejo, seats, seats[0]);
        vm.prank(seats[0]);
        vm.expectRevert(bytes("bad seat"));
        nuevo.open(ID, seats, STAKE, fundDl, playDl, pase);

        _fondear(nuevo, address(tok));
        (uint256[] memory tabla, uint64 dl, bytes memory sig) = _tablaFirmada(viejo);
        vm.expectRevert(bytes("bad signature"));
        nuevo.settle(ID, seats, tabla, dl, sig);
    }

    /// Rotar la llave del árbitro corta las firmas viejas en el acto, también la
    /// tabla de una sala ya terminada: hay que volver a firmarla con la nueva.
    function test_Vale_RotarLaLlaveMataLasFirmasViejas() public {
        (EscrowAleph esc,) = _fondeada();
        (uint256[] memory tabla, uint64 dl, bytes memory sig) = _tablaFirmada(esc);
        vm.prank(owner);
        esc.setArbiter(address(0xB0B));
        vm.expectRevert(bytes("bad signature"));
        esc.settle(ID, seats, tabla, dl, sig);
    }

    /// En todo momento hay UNA sola salida abierta para cualquiera: en el segundo
    /// justo del plazo todavía se deposita y no se reembolsa; un segundo
    /// después, al revés. (Del otro borde, el del pago, se ocupa AL-02.)
    function test_Vale_DepositarYReembolsarNoSeSuperponen() public {
        MockUSDC tok = new MockUSDC();
        EscrowAleph esc = _deploy(address(tok));
        _abrir(esc, address(tok));
        vm.warp(fundDl);
        vm.expectRevert(bytes("not expired"));
        esc.refundUnfunded(ID);
        _depositar(esc, address(tok), 1);

        vm.warp(uint256(fundDl) + 1);
        bytes memory pase = _seat(esc, seats, seats[2]);
        vm.prank(seats[2]);
        vm.expectRevert(bytes("fund expired"));
        esc.deposit(ID, pase);
        vm.prank(extrano);
        esc.refundUnfunded(ID);
        assertEq(tok.balanceOf(seats[0]), STAKE);
        assertEq(tok.balanceOf(seats[1]), STAKE);
        assertEq(tok.balanceOf(address(esc)), 0);
    }

    // --------------------------------------------------------------------- //

    function _deploy(address tok) internal returns (EscrowAleph esc) {
        esc = new EscrowAleph(tok, arbiter, platform, FEE, owner);
        vm.prank(owner);
        esc.setAllowedStake(STAKE, true);
    }

    function _fondeada() internal returns (EscrowAleph esc, MockUSDC tok) {
        tok = new MockUSDC();
        esc = _deploy(address(tok));
        _fondear(esc, address(tok));
    }

    /// El token caro detrás de un proxy con la forma del USDC real.
    function _fondeadaDetrasDeProxy() internal returns (EscrowAleph esc, HungryImpl tok) {
        tok = HungryImpl(address(new DelegatingProxy(address(new HungryImpl()))));
        esc = _deploy(address(tok));
        _fondear(esc, address(tok));
    }

    function _fondear(EscrowAleph esc, address tok) internal {
        _abrir(esc, tok);
        for (uint256 i = 1; i < N; i++) _depositar(esc, tok, i);
    }

    function _abrir(EscrowAleph esc, address tok) internal {
        _saldo(esc, tok, seats[0]);
        bytes memory pase = _seat(esc, seats, seats[0]);
        vm.prank(seats[0]);
        esc.open(ID, seats, STAKE, fundDl, playDl, pase);
    }

    function _depositar(EscrowAleph esc, address tok, uint256 i) internal {
        _saldo(esc, tok, seats[i]);
        bytes memory pase = _seat(esc, seats, seats[i]);
        vm.prank(seats[i]);
        esc.deposit(ID, pase);
    }

    function _saldo(EscrowAleph esc, address tok, address a) internal {
        MockUSDC(tok).mint(a, STAKE);
        vm.prank(a);
        MockUSDC(tok).approve(address(esc), STAKE);
    }

    function _seat(EscrowAleph esc, address[] memory lista, address player) internal view returns (bytes memory) {
        return _firmar(esc.seatDigest(ID, keccak256(abi.encode(lista)), STAKE, fundDl, playDl, player));
    }

    function _payout(EscrowAleph esc, uint256[] memory tabla, uint64 dl) internal view returns (bytes memory) {
        return _firmar(esc.payoutDigest(ID, keccak256(abi.encode(seats, tabla)), dl));
    }

    /// La tabla como la arma y la firma el árbitro: con la comisión vigente.
    function _tablaFirmada(EscrowAleph esc)
        internal
        view
        returns (uint256[] memory tabla, uint64 dl, bytes memory sig)
    {
        tabla = _todoPara(0, POT - (POT * esc.feeBps()) / 10_000);
        dl = uint64(block.timestamp + 15 minutes);
        sig = _payout(esc, tabla, dl);
    }

    function _todoPara(uint256 i, uint256 monto) internal pure returns (uint256[] memory tabla) {
        tabla = new uint256[](N);
        tabla[i] = monto;
    }

    function _enPartesIguales() internal pure returns (uint256[] memory tabla) {
        tabla = new uint256[](N);
        for (uint256 i = 0; i < N; i++) tabla[i] = NET / N;
    }

    function _copia() internal view returns (address[] memory out) {
        out = new address[](N);
        for (uint256 i = 0; i < N; i++) out[i] = seats[i];
    }

    function _firmar(bytes32 d) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ARB_PK, d);
        return abi.encodePacked(r, s, v);
    }

    function _status(EscrowAleph esc) internal view returns (EscrowAleph.Status st) {
        (,,,,, st) = esc.roomOf(ID);
    }

    /// Un tercero presenta el mismo `settle` (todo para seats[0]) con cada
    /// límite de gas del rango. Cuenta en cuántos cobró y en cuántos quedó
    /// acreditado.
    function _barrido(EscrowAleph esc, uint256 lo, uint256 hi, uint256 paso)
        internal
        returns (uint256 pagados, uint256 acreditados)
    {
        (uint256[] memory tabla, uint64 dl, bytes memory sig) = _tablaFirmada(esc);
        bytes memory data = abi.encodeCall(EscrowAleph.settle, (ID, seats, tabla, dl, sig));
        uint256 snap = vm.snapshotState();
        for (uint256 g = lo; g <= hi; g += paso) {
            vm.revertToState(snap);
            vm.prank(extrano);
            (bool ok,) = address(esc).call{gas: g}(data);
            if (!ok) continue;
            if (esc.owed(seats[0]) > 0) acreditados++;
            else pagados++;
        }
        vm.revertToState(snap);
    }
}
