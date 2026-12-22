"use client";

import { Fragment, useState } from "react";
import { PixelIcon } from "@/app/components/PixelIcon";
import { useT } from "@/app/lib/i18n";
import { netKey } from "@/app/lib/config";

export function Marquee() {
  const { t } = useT();
  const [paused, setPaused] = useState(false);
  // El diccionario separa las frases con ★ (así se lee bien ahí). Acá cada ★
  // se vuelve un rombo pixel: la estrella de texto caía en la fuente del
  // sistema y era la misma que usa cualquier ticker de plantilla.
  const frases = t(netKey("marquee"))
    .split("★")
    .map((f) => f.trim())
    .filter(Boolean);
  // Se mueve sola y no termina: tiene que poder frenarse (WCAG 2.2.2). Con
  // "reducir movimiento" ya viene quieta y el botón no hace falta.
  const label = t(paused ? "marquee.play" : "marquee.pause");
  return (
    <aside aria-label={t("marquee.label")} className="relative">
      <div className={`marquee ${paused ? "marquee--quieta" : ""}`}>
        <span>
          {frases.map((f, i) => (
            <Fragment key={i}>
              {i > 0 && <PixelIcon name="diamond" className="marquee-sep" />}
              {f}
            </Fragment>
          ))}
        </span>
      </div>
      <button
        type="button"
        onClick={() => setPaused((p) => !p)}
        aria-label={label}
        title={label}
        className="marquee-boton"
      >
        <PixelIcon name={paused ? "play" : "pause"} />
      </button>
    </aside>
  );
}
