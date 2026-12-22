// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {EscrowAleph} from "../src/EscrowAleph.sol";
import {MockUSDC} from "./MockUSDC.sol";
import {GasHungryUSDC} from "./GasHungryUSDC.sol";
import {DelegatingProxy, HungryImpl, AllGasRejectUSDC} from "./ProxyUSDC.sol";

/// @notice La revisión de EscrowAleph (2026-12-21), en tests. Informe:
///         docs/auditorias/2026-12-21-revision-escrow-aleph.md.
///
///         OJO con los `test_Hallazgo_*`: prueban lo que el contrato hace HOY,
///         no lo que debería hacer. Existen para que cada hallazgo del informe
///         esté demostrado y no solo dicho. El día que `EscrowAleph` reciba los
///         arreglos que ya tiene `Escrow1v1`, estos tests fallan: ahí se dan
///         vuelta y quedan como prueba de regresión (el modelo es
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
    // AL-01. La comisión no queda congelada en la sala                        //
    // ===================================================================== //
    // `settle` calcula el neto con el `feeBps` del momento. La tabla que firma
    // el árbitro se arma con la comisión de cuando terminó la partida: si el
    // dueño la cambia en el medio, la suma deja de dar y la sala no se puede
    // liquidar, ni subiendo la comisión ni bajándola.

    function test_Hallazgo_CambiarLaComisionTrabaLasLiquidacionesYaFirmadas() public {
        (EscrowAleph esc,) = _fondeada();
        (uint256[] memory tabla, uint64 dl, bytes memory sig) = _tablaFirmada(esc);
        uint256 snap = vm.snapshotState();

        uint16[2] memory nuevas = [uint16(1400), uint16(1600)];
        for (uint256 i = 0; i < 2; i++) {
            vm.revertToState(snap);
            vm.prank(owner);
            esc.setFeeBps(nuevas[i]);
            vm.expectRevert(bytes("bad sum"));
            esc.settle(ID, seats, tabla, dl, sig);
        }
    }

    /// Hasta dónde llega: si nadie vuelve la comisión a su lugar ni se firma
    /// otra tabla, pasada la gracia quien perdió pide el reembolso, y quien
    /// ganó recibe su stake en vez del premio.
    function test_Hallazgo_ConLaComisionCambiadaElPremioTerminaEnReembolso() public {
        (EscrowAleph esc, MockUSDC tok) = _fondeada();
        (uint256[] memory tabla, uint64 dl, bytes memory sig) = _tablaFirmada(esc);
        assertEq(tabla[0], NET, "seats[0] habia ganado todo");
        vm.prank(owner);
        esc.setFeeBps(1000); // hasta una rebaja lo rompe

        vm.expectRevert(bytes("bad sum"));
        esc.settle(ID, seats, tabla, dl, sig);

        vm.warp(uint256(playDl) + GRACE + 1);
        vm.prank(seats[1]); // perdió
        esc.refundExpired(ID);
        assertEq(tok.balanceOf(seats[0]), STAKE, "quien gano recibe su stake, no el premio");
        assertEq(tok.balanceOf(seats[1]), STAKE, "quien perdio recupera lo suyo");
    }

    /// La otra cara: una sala que se fondeó con 15 % se liquida con 20 %.
    function test_Hallazgo_LaComisionNuevaSeCobraEnSalasYaFondeadas() public {
        (EscrowAleph esc, MockUSDC tok) = _fondeada();
        vm.prank(owner);
        esc.setFeeBps(2000);
        uint256 net20 = POT - (POT * 2000) / 10_000;
        uint256[] memory tabla = _todoPara(0, net20);
        uint64 dl = uint64(block.timestamp + 15 minutes);
        bytes memory sig = _payout(esc, tabla, dl);
        esc.settle(ID, seats, tabla, dl, sig);
        assertEq(tok.balanceOf(seats[0]), net20);
        assertLt(tok.balanceOf(seats[0]), NET, "cobro menos de lo que prometia la mesa al entrar");
    }

    // ===================================================================== //
    // AL-02. La tabla firmada puede vencer DESPUÉS de abrirse el reembolso     //
    // ===================================================================== //
    // Es F-03 del 1v1. El contrato no compara el vencimiento con
    // `playDeadline + REFUND_GRACE`: si el árbitro firma tarde (estuvo caído),
    // valen a la vez el pago y el reembolso, y gana quien llegue primero.

    function test_Hallazgo_PagoYReembolsoValenALaVezSiElArbitroFirmaTarde() public {
        (EscrowAleph esc, MockUSDC tok) = _fondeada();
        vm.warp(uint256(playDl) + GRACE + 1); // el árbitro volvió tarde
        uint256[] memory tabla = _todoPara(0, NET);
        uint64 dl = uint64(block.timestamp + 30 minutes);
        bytes memory sig = _payout(esc, tabla, dl);
        uint256 snap = vm.snapshotState();

        // Mismo bloque, camino A: se presenta el pago.
        esc.settle(ID, seats, tabla, dl, sig);
        assertEq(tok.balanceOf(seats[0]), NET);

        // Mismo bloque, camino B: quien perdió ve la firma y se adelanta.
        vm.revertToState(snap);
        vm.prank(seats[1]);
        esc.refundExpired(ID);
        assertEq(tok.balanceOf(seats[1]), STAKE, "la derrota se volvio reembolso");
        vm.expectRevert(bytes("not funded"));
        esc.settle(ID, seats, tabla, dl, sig);
    }

    function testFuzz_Hallazgo_CualquierVencimientoVale(uint64 dl) public {
        (EscrowAleph esc,) = _fondeada();
        dl = uint64(bound(dl, uint256(playDl) + GRACE + 1, type(uint64).max));
        uint256[] memory tabla = _todoPara(0, NET);
        esc.settle(ID, seats, tabla, dl, _payout(esc, tabla, dl));
        assertEq(uint8(_status(esc)), uint8(EscrowAleph.Status.Settled));
    }

    // ===================================================================== //
    // AL-03. La guarda de gas de `_pay` no vale detrás de un proxy            //
    // ===================================================================== //
    // Es F-01 y RT3-01 del 1v1. El USDC real es un proxy: si su implementación
    // se queda sin gas, al escrow le vuelve ~1/32 y la guarda (1/63) lo toma
    // por un rechazo. Hoy no se alcanza, porque un transfer cuesta ~41k.

    /// Con lo que cuesta HOY un transfer (y con más del doble) no hay forma de
    /// forzar un crédito eligiendo el gas.
    function test_Vale_ConElCostoDeHoyNadieFuerzaUnCredito() public {
        (EscrowAleph esc, HungryImpl tok) = _fondeadaDetrasDeProxy();
        tok.setHungry(seats[0], 100_000);
        (uint256 pagados, uint256 acreditados) = _barrido(esc, 100_000, 2_000_000, 10_000);
        assertGt(pagados, 0);
        assertEq(acreditados, 0);
    }

    /// Con un USDC futuro caro, un tercero que elige el gas convierte el premio
    /// de una cuenta sana en un crédito (no se pierde: queda en `owed`).
    function test_Hallazgo_ConUnUsdcCaroUnTerceroFuerzaElCredito() public {
        (EscrowAleph esc, HungryImpl tok) = _fondeadaDetrasDeProxy();
        tok.setHungry(seats[0], 1_500_000);
        (uint256 pagados, uint256 acreditados) = _barrido(esc, 200_000, 3_000_000, 10_000);
        assertGt(pagados, 0, "con gas de sobra cobra");
        assertGt(acreditados, 0, "con gas justo queda acreditado: decide quien llama");
    }

    // ===================================================================== //
    // AL-04. Un rechazo que quema todo el gas traba la sala entera            //
    // ===================================================================== //
    // Es F-02 del 1v1, y acá pesa más: arrastra a los otros 3 a 7 asientos.
    // Solo pasa si el token rechaza con INVALID y SIN proxy en el medio; el
    // USDC de hoy rechaza con un `require` y va detrás de un proxy.

    function test_Hallazgo_UnRechazoQueQuemaElGasTrabaTodasLasSalidas() public {
        AllGasRejectUSDC tok = new AllGasRejectUSDC();
        EscrowAleph esc = _deploy(address(tok));
        _fondear(esc, address(tok));
        tok.flag(seats[3], true);

        uint256[] memory tabla = _enPartesIguales();
        uint64 dl = uint64(block.timestamp + 15 minutes);
        bytes memory sig = _payout(esc, tabla, dl);
        vm.expectRevert(bytes("insufficient gas"));
        esc.settle(ID, seats, tabla, dl, sig);

        vm.prank(arbiter);
        vm.expectRevert(bytes("insufficient gas"));
        esc.cancelRoom(ID);

        vm.warp(uint256(playDl) + GRACE + 1);
        vm.expectRevert(bytes("insufficient gas"));
        esc.refundExpired(ID);
        assertEq(tok.balanceOf(address(esc)), POT, "el pozo entero sigue adentro");
    }

    // ===================================================================== //
    // AL-05. Una sala no tiene duración máxima                                //
    // ===================================================================== //
    // Es F-04 del 1v1. Un pase mal firmado (un bug, una variable con un cero de
    // más, una llave filtrada) puede poner plazos de años: solo el árbitro o el
    // dueño lo destraban.

    function test_Hallazgo_UnPlazoAbsurdoSoloLoDestrabaElDuenoOElArbitro() public {
        MockUSDC tok = new MockUSDC();
        EscrowAleph esc = _deploy(address(tok));
        fundDl = type(uint64).max - 1;
        playDl = type(uint64).max;
        _abrir(esc, address(tok));

        vm.warp(block.timestamp + 3650 days); // diez años
        vm.startPrank(seats[0]);
        vm.expectRevert(bytes("not expired"));
        esc.refundUnfunded(ID);
        vm.expectRevert(bytes("not funded"));
        esc.refundExpired(ID);
        vm.expectRevert(bytes("not allowed"));
        esc.cancelRoom(ID);
        vm.stopPrank();

        vm.prank(owner);
        esc.cancelRoom(ID);
        assertEq(tok.balanceOf(seats[0]), STAKE, "la Safe lo devuelve");
    }

    // ===================================================================== //
    // AL-06. La wallet de la plataforma puede ser el escrow o el USDC         //
    // ===================================================================== //
    // Es F-06 del 1v1. Un error de configuración deja la comisión varada: la
    // plata de los jugadores no se toca.

    function test_Hallazgo_LaComisionQuedaVaradaSiLaWalletEsElEscrow() public {
        (EscrowAleph esc, MockUSDC tok) = _fondeada();
        vm.prank(owner);
        esc.setPlatformWallet(address(esc)); // el contrato no lo rechaza
        (uint256[] memory tabla, uint64 dl, bytes memory sig) = _tablaFirmada(esc);
        esc.settle(ID, seats, tabla, dl, sig);
        assertEq(tok.balanceOf(seats[0]), NET, "el premio sale igual");
        assertEq(tok.balanceOf(address(esc)), POT - NET, "la comision quedo adentro");
        assertEq(esc.owed(address(esc)), 0, "y nadie la puede retirar");
    }

    function test_Hallazgo_ElConstructorAceptaElUsdcComoWallet() public {
        MockUSDC tok = new MockUSDC();
        EscrowAleph esc = new EscrowAleph(address(tok), arbiter, address(tok), FEE, owner);
        assertEq(esc.platformWallet(), address(tok));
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

    /// En todo momento hay UNA sola salida abierta para cualquiera, salvo la
    /// superposición de AL-02: en el segundo justo del plazo todavía se deposita
    /// y no se reembolsa; un segundo después, al revés.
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
