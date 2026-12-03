// Política de prueba para la CLI: en vivo, sigue de largo (una por partida).
export default {
  liveStrategy() {
    return { maxTicks: 600, decide: () => null };
  },
};
