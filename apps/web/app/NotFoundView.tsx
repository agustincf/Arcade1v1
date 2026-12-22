"use client";

import { LocaleLink as Link } from "@/app/components/LocaleLink";
import { PixelIcon } from "@/app/components/PixelIcon";
import { useT } from "@/app/lib/i18n";

export function NotFoundView() {
  const { t } = useT();
  return (
    <div className="mx-auto mt-6 max-w-md">
      <div className="win">
        <div className="win-title">
          <span>404</span>
        </div>
        <div className="p-6 text-center">
          <PixelIcon name="skull" px={5} className="text-(--color-accent)" />
          <h1 className="font-pixel mt-5 text-px16 leading-relaxed text-(--color-text-strong)">
            {t("nf.title")}
          </h1>
          <p className="mt-3 text-base leading-relaxed text-(--color-muted)">{t("nf.body")}</p>
          <div className="mt-6 flex flex-col gap-3">
            <Link href="/" className="btn3d btn3d--magenta w-full">
              {t("nf.home")}
            </Link>
            <Link href="/agents" className="btn3d btn3d--cyan w-full">
              {t("nf.agents")}
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
