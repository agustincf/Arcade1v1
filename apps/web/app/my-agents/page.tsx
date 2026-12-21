"use client";

// MIS AGENTES: el "garage" del usuario. Lista sus agentes hosteados con ELO,
// historial W/L y pausa/reanudar. Todo lo administrativo va firmado.

import { useCallback, useEffect, useState } from "react";
import { LocaleLink as Link } from "@/app/components/LocaleLink";
import { useSignMessage } from "wagmi";
import { agentAuthMessage } from "@arcade1v1/game-sdk/auth";
import { useT } from "@/app/lib/i18n";
import { useWallet, useEnsureChain } from "@/app/lib/wallet";
import { GameIcon } from "@/app/components/GameIcon";
import { listAgents, agentAction, warmUpArbiter, type AgentView } from "@/app/lib/arbiter";
import { failureText } from "@/app/lib/errors";
import { ProfileEditor } from "./ProfileEditor";
import { HostedPausedNotice } from "@/app/components/HostedPausedNotice";
import { HOSTED_AGENTS_PAUSED } from "@/app/lib/config";
import { Offline } from "@/app/components/Offline";
import { PixelIcon } from "@/app/components/PixelIcon";

export default function MyAgentsPage() {
  const { t } = useT();
  const { address, connect } = useWallet();
  const { signMessageAsync } = useSignMessage();
  const ensureChain = useEnsureChain();
  const [agents, setAgents] = useState<AgentView[] | null>(null);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  // Motivo del fallo, visible: pausar/reanudar fallaba EN SILENCIO (firma
  // cancelada o rechazo del server) y el botón parecía roto.
  const [err, setErr] = useState<{ key: string; vars?: Record<string, string | number> } | null>(
    null,
  );

  const refresh = useCallback(async () => {
    if (!address) return;
    setOffline(false);
    try {
      setAgents(await listAgents(address));
    } catch {
      // Antes quedaba en "todavía no tenés agentes", que asustaba al que sí.
      setOffline(true);
    }
  }, [address]);

  useEffect(() => {
    warmUpArbiter();
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);

  async function toggle(a: AgentView) {
    setBusy(a.id);
    setErr(null);
    const action = a.active ? "pause" : "resume";
    const ts = Date.now();
    let signature: string;
    try {
      await ensureChain();
      signature = await signMessageAsync({
        message: agentAuthMessage(action, a.id, a.owner, ts),
      });
    } catch (e) {
      setErr(failureText("sign", e));
      setBusy(null);
      return;
    }
    try {
      await agentAction(a.id, { action, signature, ts });
      await refresh();
    } catch (e) {
      setErr(failureText("server", e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto max-w-2xl">
      <Link href="/" className="volver">
        {t("back")}
      </Link>

      {/* Tu perfil humano (nombre + avatar): vive acá, el hub del que ya entró. */}
      {address && (
        <div className="mt-3">
          <ProfileEditor address={address} />
        </div>
      )}

      <HostedPausedNotice className="mt-3" />

      <div className="win mt-3">
        <div className="win-title">
          <h1>{t("myagents.title")}</h1>
          {agents && agents.length > 0 && <span className="chip">{agents.length}</span>}
        </div>
        <div className="p-5">
          {!address ? (
            <div className="py-8 text-center">
              <p className="mx-auto max-w-md text-base leading-relaxed text-(--color-muted-bright)">
                {t("myagents.connect")}
              </p>
              <button onClick={connect} className="btn3d btn3d--magenta mt-5">
                {t("connect")}
              </button>
              <p className="mt-3">
                <Link href="/build" className="volver">
                  {t("myagents.noWallet")}
                </Link>
              </p>
            </div>
          ) : offline ? (
            <Offline onRetry={refresh} />
          ) : agents === null ? (
            <p role="status" className="py-8 text-center text-base text-(--color-muted-2)">
              {t("loading")}
            </p>
          ) : agents.length === 0 ? (
            <div className="py-8 text-center">
              <p className="text-base text-(--color-muted)">{t("myagents.empty")}</p>
              <Link href="/build" className="btn3d btn3d--magenta mt-5">
                <PixelIcon name="agent" className="mr-2" />
                {t("myagents.buildFirst")}
              </Link>
            </div>
          ) : (
            <>
              {err && (
                <p role="alert" className="mb-3 text-center text-sm text-(--color-lose)">
                  {t(err.key, err.vars)}
                </p>
              )}
              <div className="flex flex-col gap-3">
                {agents.map((a) => (
                  <div key={a.id} className="win p-3 sm:p-4">
                    <div className="flex items-center gap-3">
                      <span className="text-3xl">{a.avatar}</span>
                      <Link
                        href={`/my-agents/${a.id}`}
                        className="font-pixel flex min-h-11 min-w-0 flex-1 items-center text-px8 leading-relaxed text-(--color-text) hover:text-(--color-accent-2)"
                      >
                        <span className="truncate">{a.name}</span>
                      </Link>
                      <span className={`chip ${a.active ? "chip--live" : ""}`}>
                        {a.active ? t("myagents.active") : t("myagents.paused")}
                      </span>
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-(--color-muted-2)">
                        <span className="flex items-center gap-1.5">
                          <GameIcon id={a.game} size={16} /> {t(`game.${a.game}.name`)}
                        </span>
                        <span>
                          ELO <b className="text-(--color-gold)">{a.rating}</b>
                        </span>
                        <span>
                          {t("myagents.record", {
                            w: a.stats.wins,
                            l: a.stats.losses,
                            d: a.stats.draws,
                          })}
                        </span>
                      </div>
                      <button
                        onClick={() => toggle(a)}
                        disabled={busy === a.id}
                        className="btn3d btn3d--sm btn3d--cyan shrink-0 disabled:opacity-50"
                      >
                        <PixelIcon name={a.active ? "pause" : "play"} className="mr-2" />
                        {a.active ? t("agent.pause") : t("agent.resume")}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
              <Link href="/build" className="btn3d btn3d--magenta mt-5 w-full">
                + {t("myagents.buildAnother")}
              </Link>
            </>
          )}
        </div>
      </div>

      {!HOSTED_AGENTS_PAUSED && (
        <p className="mt-3 text-center text-sm leading-relaxed text-(--color-muted-2)">
          {t("myagents.note")}
        </p>
      )}
    </div>
  );
}
