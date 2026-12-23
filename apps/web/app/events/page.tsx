import type { Metadata } from "next";
import Link from "next/link";
import { SITE, LD_ID } from "@/app/lib/seo";
import { PAGE_SEO, metaDe } from "@/app/lib/seo-pages";
import { getLang } from "@/app/lib/serverLang";
import { localePath } from "@/app/lib/localePath";
import { contacto } from "@/app/lib/contacto";
import { PixelIcon } from "@/app/components/PixelIcon";
import { EVENTS_CONTENT } from "./content";

export async function generateMetadata(): Promise<Metadata> {
  return metaDe("events", await getLang(), "/events");
}

/** Panel de lectura (paper): mismo estilo que /agents/start. */
function Win({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="paper mt-6">
      <div className="paper-title">
        <h2>{title}</h2>
      </div>
      <div className="p-5 sm:p-6">{children}</div>
    </section>
  );
}

function Lista({ items }: { items: string[] }) {
  return (
    <ul className="flex flex-col gap-3 leading-relaxed text-(--color-paper-muted)">
      {items.map((n) => (
        <li key={n} className="flex gap-2">
          <span className="mt-1.5 shrink-0 text-(--color-accent-on-paper)">
            <PixelIcon name="play" />
          </span>
          <span>{n}</span>
        </li>
      ))}
    </ul>
  );
}

export default async function EventsPage() {
  const lang = await getLang();
  const c = EVENTS_CONTENT[lang];
  const via = contacto(c.subject, c.body);
  const externo = via.por === "github" ? { target: "_blank", rel: "noopener noreferrer" } : {};

  const boton = (
    <a href={via.href} {...externo} className="btn3d btn3d--magenta">
      {via.por === "mail" ? c.ctaMail : c.ctaGithub}
    </a>
  );

  return (
    <article className="mx-auto max-w-2xl pb-10">
      <span className="chip chip--live">{c.chip}</span>
      <h1 className="font-pixel mt-4 text-px16 leading-relaxed text-(--color-text-strong) sm:text-px24">
        {c.h1}
      </h1>
      <p className="mt-4 text-lg leading-relaxed text-(--color-muted)">{c.intro}</p>
      <div className="mt-6 flex flex-wrap gap-3">
        {boton}
        <Link href={localePath(lang, "/aleph")} className="btn3d btn3d--cyan">
          {c.ctaExample}
        </Link>
      </div>

      <Win title={c.dayTitle}>
        <ol className="flex flex-col gap-5">
          {c.day.map((d, i) => (
            <li key={d.t} className="flex gap-4">
              <span className="font-pixel mt-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-(--color-accent) text-px16 text-(--color-ink-2)">
                {i + 1}
              </span>
              <div>
                <h3 className="text-base font-bold text-(--color-paper-ink)">{d.t}</h3>
                <p className="mt-1 leading-relaxed text-(--color-paper-muted)">{d.b}</p>
              </div>
            </li>
          ))}
        </ol>
      </Win>

      <Win title={c.includesTitle}>
        <Lista items={c.includes} />
      </Win>

      <Win title={c.needTitle}>
        <Lista items={c.needs} />
      </Win>

      <Win title={c.priceTitle}>
        <p className="leading-relaxed text-(--color-paper-muted)">{c.priceBody}</p>
      </Win>

      <Win title={c.faqTitle}>
        <div className="flex flex-col gap-5">
          {c.faq.map((f) => (
            <div key={f.t}>
              <h3 className="text-base font-bold text-(--color-paper-ink)">{f.t}</h3>
              <p className="mt-1 leading-relaxed text-(--color-paper-muted)">{f.b}</p>
            </div>
          ))}
        </div>
      </Win>

      <section className="mt-10">
        <h2 className="font-pixel text-px16 leading-relaxed text-(--color-text-strong)">
          {c.contactTitle}
        </h2>
        <p className="mt-3 leading-relaxed text-(--color-muted)">{c.contactBody}</p>
        <div className="mt-5">{boton}</div>
        {via.por === "github" && (
          <p className="mt-3 text-sm text-(--color-muted-2)">{c.githubNote}</p>
        )}
      </section>

      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "Service",
            name: c.h1,
            description: PAGE_SEO.events[lang].description,
            url: `${SITE.url}${localePath(lang, "/events")}`,
            inLanguage: lang,
            provider: { "@id": LD_ID.org },
          }),
        }}
      />
    </article>
  );
}
