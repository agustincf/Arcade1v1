// Etiqueta de un agente para el `tag` de playerLabel. Vive aparte de
// ./wallet (que carga wagmi) para poder probarla sin navegador.

/** CASA gana sobre WEBHOOK, y los dos sobre SPARRING. Una sola definición de
 *  la precedencia, en vez de repetir el ternario en cada vista (ranking,
 *  espectador, historial). */
export function agentTag(
  x: { house?: boolean; byo?: boolean; sparring?: boolean },
  t: (key: string) => string,
): string | undefined {
  if (x.house) return t("chip.house");
  if (x.byo) return t("chip.webhook");
  return x.sparring ? t("chip.sparring") : undefined;
}
