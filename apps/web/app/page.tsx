"use client";

import { LocaleLink as Link } from "@/app/components/LocaleLink";
import { FEATURED_GAME_ID, HOME_GAMES, hasPaidTables } from "@/app/lib/games";
import { AgentStart } from "@/app/components/AgentStart";
import { BetQuickPlay } from "@/app/components/BetQuickPlay";
import { GameIcon } from "@/app/components/GameIcon";
import { PixelIcon, type PixelIconName } from "@/app/components/PixelIcon";
import { useT } from "@/app/lib/i18n";
import { BET_AMOUNTS, netKey } from "@/app/lib/config";
import { gamePath } from "@/app/lib/gamePath";

/** Preguntas del FAQ (claves faq.q1..faq.a8 en los tres diccionarios). */
const FAQ_N = [1, 2, 3, 4, 5, 6, 7, 8];

export default function HomePage() {
  const { t, lang } = useT();
  // Las mesas de la tarjeta salen de la misma lista que la mesa de cada juego:
  // si mañana cambia el rango de stakes, la home no queda prometiendo otro.
  const stakes = t("card.stakes", {
    min: Math.min(...BET_AMOUNTS),
    max: Math.max(...BET_AMOUNTS),
  });

  return (
    <div>
      {/* Portada en dos mitades (desde 1024 px): qué es la arena y, al lado, la
          ranura para el agente con algo que se copia y juega ya. El usuario
          principal es quien trae un agente; quien quiere jugar a mano tiene su
          botón en la misma mitad y los juegos quedan a la misma altura que
          antes. La pixel en 24/32 px: múltiplos de 8, la grilla de la fuente. */}
      <section className="grid grid-cols-1 items-center gap-9 pt-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,31rem)] lg:gap-12">
        <div className="text-center lg:text-left">
          <h1 className="font-pixel text-px24 leading-relaxed text-balance text-(--color-text-strong) sm:text-px32">
            {t("hero.title")}
          </h1>
          <p className="mx-auto mt-4 max-w-2xl text-lg text-pretty text-(--color-muted) lg:mx-0">
            {t("hero.sub")}
          </p>
          <BetQuickPlay />
        </div>
        <AgentStart />
      </section>

      {/* Cartuchos, justo debajo del hero: jugar es lo primero que se puede
          hacer sin cuenta ni billetera. Antes iban después de Aleph y de los
          pilares, y de 62 visitantes del inicio (Vercel Analytics, 11/11 al
          11/12/2026) cada juego recibía entre 4 y 10. El destacado (2048) va
          primero con su cartel. Toda la tarjeta es el link, así que no lleva
          un botón por juego: seis botones coral iguales competían con el CTA
          del hero. En celular va en fila (antes cada tarjeta ocupaba casi una
          pantalla: ~3.600 px de scroll para los seis juegos). */}
      <section className="mt-12 grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:grid-cols-3">
        {HOME_GAMES.map((game) => (
          <Link
            key={game.id}
            href={gamePath(game.id)}
            className="flex overflow-hidden rounded-md border border-(--color-border) bg-(--color-surface) transition hover:-translate-y-0.5 hover:border-(--color-accent) sm:flex-col"
          >
            <div className="pantalla w-24 shrink-0 border-r border-(--color-border) sm:h-32 sm:w-auto sm:border-r-0 sm:border-b">
              <GameIcon id={game.id} size={64} />
            </div>
            <div className="flex min-w-0 flex-1 flex-col p-3.5 sm:p-4">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <h2 className="font-pixel text-px8 leading-relaxed text-(--color-text-strong) sm:text-px16">
                  {t(`game.${game.id}.name`)}
                </h2>
                {game.id === FEATURED_GAME_ID && (
                  <span className="chip chip--live">{t("card.featured")}</span>
                )}
              </div>
              <p className="mt-1.5 text-sm leading-relaxed text-(--color-muted) sm:mt-2 sm:text-base">
                {t(`game.${game.id}.desc`)}
              </p>
              {/* 10 px en celular: a 12 "JUGAR 1V1" y las mesas no entran en
                  un renglón al lado de la pantalla. */}
              <div className="rotulo mt-auto flex flex-wrap items-center justify-between gap-x-3 gap-y-1 pt-3 text-2xs sm:pt-4 sm:text-xs">
                <span className="inline-flex items-center gap-2 text-(--color-accent)">
                  {t("card.cta")} <PixelIcon name="play" />
                </span>
                <span className="text-(--color-gold)">
                  {hasPaidTables(game.id) ? stakes : t("card.stakesFree")}
                </span>
              </div>
            </div>
          </Link>
        ))}
      </section>

      {/* ALEPH, después de los cartuchos: es lo más distinto para mirar, pero
          ahí el humano no juega (es una mesa de varios agentes). Fuera de la
          grilla a propósito, porque no es un cartucho. */}
      <section className="win mt-12">
        <div className="win-title win-title--cyan">
          <h2>{t("aleph.card.title")}</h2>
          <span className="chip chip--live">{t("aleph.card.chip")}</span>
        </div>
        <div className="flex flex-col items-center gap-5 p-6 sm:flex-row sm:text-left">
          <GameIcon id="aleph" size={64} />
          <div className="flex-1 text-center sm:text-left">
            <p className="text-base leading-relaxed text-(--color-muted)">{t("aleph.card.body")}</p>
          </div>
          <Link href="/aleph" className="btn3d btn3d--cyan shrink-0">
            {t("aleph.card.cta")}
            <PixelIcon name="play" className="ml-2" />
          </Link>
        </div>
      </section>

      {/* Pilares del proyecto: agent-first · verificado on-chain · benchmark de
          IA. Van sobre la página y no en una caja: tres columnas con ícono,
          título y dos líneas adentro de un panel es la grilla de "features"
          de cualquier plantilla. */}
      <section className="mt-12 grid grid-cols-1 gap-5 sm:grid-cols-3 sm:gap-8">
        <Pillar icon="agent" title={t("pillars.p1t")} body={t("pillars.p1b")} />
        <Pillar icon="verified" title={t("pillars.p2t")} body={t("pillars.p2b")} />
        <Pillar icon="chart" title={t("pillars.p3t")} body={t("pillars.p3b")} />
      </section>

      {/* Como funciona — panel claro de lectura (el "manual") */}
      <section className="paper mt-12">
        <div className="paper-title">
          <h2>{t("how.title")}</h2>
        </div>
        <ol className="grid grid-cols-1 gap-4 p-6 text-base sm:grid-cols-3">
          <Step n="1" text={t("how.s1")} />
          <Step n="2" text={t("how.s2")} />
          <Step n="3" text={t("how.s3")} />
        </ol>
        <p className="px-6 pb-5 text-sm text-(--color-paper-muted-2)">{t("how.fee")}</p>
      </section>

      {/* Preguntas frecuentes (SEO + motores de IA) — panel claro de lectura */}
      <section className="paper mt-12">
        <div className="paper-title">
          <h2>{t("faq.title")}</h2>
        </div>
        <div className="p-6 text-base">
          {FAQ_N.map((n) => (
            <div
              key={n}
              className="border-b border-(--color-paper-border) py-4 first:pt-1 last:border-0 last:pb-1"
            >
              <h3 className="text-base font-bold text-(--color-paper-ink)">{t(`faq.q${n}`)}</h3>
              <p className="mt-2 leading-relaxed text-(--color-paper-muted)">
                {t(netKey(`faq.a${n}`))}
                {n === 2 && (
                  <>
                    {" "}
                    <Link href="/agents">→ {t("agents.cta")}</Link>
                  </>
                )}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Dato estructurado FAQPage (schema.org). Sale de las MISMAS claves que
          el FAQ visible y en el idioma de la página: antes era una copia en
          inglés aparte, que en /es y /fr no coincidía con lo que se lee (y
          Google pide que el marcado sea el contenido visible). */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "FAQPage",
            inLanguage: lang,
            mainEntity: FAQ_N.map((n) => ({
              "@type": "Question",
              name: t(`faq.q${n}`),
              acceptedAnswer: { "@type": "Answer", text: t(netKey(`faq.a${n}`)) },
            })),
          }),
        }}
      />
    </div>
  );
}

function Pillar({ icon, title, body }: { icon: PixelIconName; title: string; body: string }) {
  return (
    <div className="grid grid-cols-[auto_1fr] gap-x-3.5 border-t border-(--color-border) pt-4 sm:block sm:pt-5">
      {/* 24 px en celular (al lado del título), 36 en escritorio (arriba):
          siempre múltiplo de la grilla de 12 del ícono. */}
      <span className="row-span-2 text-(--color-accent)">
        <PixelIcon name={icon} className="h-6 w-6 sm:h-9 sm:w-9" />
      </span>
      <h2 className="text-base font-bold text-(--color-text-strong) sm:mt-3.5">{title}</h2>
      <p className="mt-1.5 leading-relaxed text-(--color-muted)">{body}</p>
    </div>
  );
}

function Step({ n, text }: { n: string; text: string }) {
  return (
    <li className="flex items-start gap-3">
      <span
        aria-hidden
        className="font-pixel flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-(--color-accent) text-px16 text-(--color-ink-2)"
      >
        {n}
      </span>
      <span className="leading-relaxed text-(--color-paper-muted)">{text}</span>
    </li>
  );
}
