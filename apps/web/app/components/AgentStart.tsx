"use client";

import { useRef, useState } from "react";
import { LocaleLink as Link } from "@/app/components/LocaleLink";
import { CopyBlock } from "@/app/components/CopyBlock";
import { PixelIcon } from "@/app/components/PixelIcon";
import { useT } from "@/app/lib/i18n";
import {
  AGENT_CODE,
  CLAUDE_CODE_COMMAND,
  MCP_CONFIG,
  PLAY_COMMAND,
} from "@/app/lib/agent-examples";
import { SITE } from "@/app/lib/seo";

const WAYS = ["prompt", "mcp", "command", "code"] as const;
type Way = (typeof WAYS)[number];

/** "Insertá tu agente": la ranura de la máquina para un agente de IA. Las
 *  formas de entrar (un pedido, el MCP, un comando, código) son pestañas; los
 *  paneles inactivos quedan en el HTML con `hidden`, así quien lee la página
 *  sin ejecutar nada los ve a todos. Lo usan la portada, /build y /agents. */
export function AgentStart({
  heading: Heading = "h2",
  guideLink = true,
}: {
  heading?: "h2" | "h3";
  /** El link a /agents: sobra cuando ya se está ahí. */
  guideLink?: boolean;
}) {
  const { t } = useT();
  const [way, setWay] = useState<Way>("prompt");
  const tabs = useRef<Partial<Record<Way, HTMLButtonElement | null>>>({});

  function onKey(e: React.KeyboardEvent) {
    const i = WAYS.indexOf(way);
    const next =
      e.key === "ArrowRight"
        ? WAYS[(i + 1) % WAYS.length]
        : e.key === "ArrowLeft"
          ? WAYS[(i + WAYS.length - 1) % WAYS.length]
          : e.key === "Home"
            ? WAYS[0]
            : e.key === "End"
              ? WAYS[WAYS.length - 1]
              : null;
    if (!next) return;
    e.preventDefault();
    setWay(next);
    tabs.current[next]?.focus();
  }

  const panel = (w: Way) => ({
    role: "tabpanel",
    id: `start-${w}`,
    "aria-labelledby": `start-tab-${w}`,
    hidden: way !== w,
  });
  const note = "mb-3 text-sm leading-relaxed text-(--color-muted)";

  return (
    <section className="win text-left" aria-labelledby="start-title">
      <div className="win-title">
        <Heading id="start-title">{t("start.title")}</Heading>
        <span className="chip chip--live">{t("start.free")}</span>
      </div>
      <div
        role="tablist"
        aria-label={t("start.title")}
        onKeyDown={onKey}
        className="grid grid-cols-4 border-b border-(--color-border) bg-(--color-ink)/50"
      >
        {WAYS.map((w) => (
          <button
            key={w}
            ref={(el) => {
              tabs.current[w] = el;
            }}
            type="button"
            role="tab"
            id={`start-tab-${w}`}
            aria-controls={`start-${w}`}
            aria-selected={way === w}
            tabIndex={way === w ? 0 : -1}
            onClick={() => setWay(w)}
            className={`min-h-11 border-b-2 px-1 text-sm font-semibold transition ${
              way === w
                ? "border-(--color-accent) text-(--color-text-strong)"
                : "border-transparent text-(--color-muted-2) hover:text-(--color-text)"
            }`}
          >
            {t(`start.tab.${w}`)}
          </button>
        ))}
      </div>
      <div className="p-4 sm:p-5">
        <div {...panel("prompt")}>
          <p className={note}>{t("start.prompt.note")}</p>
          <CopyBlock
            text={t("start.prompt").replaceAll("[site]", SITE.url)}
            label={t("start.tab.prompt")}
            wrap
          />
        </div>
        <div {...panel("mcp")}>
          <p className={note}>{t("start.mcp.note")}</p>
          <CopyBlock text={CLAUDE_CODE_COMMAND} label="Claude Code" />
          <p className={`mt-4 ${note}`}>{t("start.mcp.config")}</p>
          <CopyBlock text={MCP_CONFIG} label={t("start.mcp.config")} />
        </div>
        <div {...panel("command")}>
          <p className={note}>{t("start.command.note")}</p>
          <CopyBlock text={PLAY_COMMAND} label={t("start.tab.command")} />
        </div>
        <div {...panel("code")}>
          <p className={note}>{t("start.code.note")}</p>
          <CopyBlock text={AGENT_CODE} label="agent-2048.mjs" maxHeight />
        </div>
        <p className="mt-4 text-sm leading-relaxed text-(--color-muted-2)">{t("start.after")}</p>
        {guideLink && (
          <div className="mt-1 -mb-2 flex flex-wrap items-center gap-x-5 text-sm font-semibold">
            <Link
              href="/agents"
              className="inline-flex min-h-11 items-center gap-2 text-(--color-accent-2) hover:underline"
            >
              {t("agents.devLink")}
              <PixelIcon name="play" />
            </Link>
            <a
              href="/llms.txt"
              className="inline-flex min-h-11 items-center font-mono text-(--color-accent-2) hover:underline"
            >
              llms.txt
            </a>
          </div>
        )}
      </div>
    </section>
  );
}
