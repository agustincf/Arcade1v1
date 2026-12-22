"use client";

import { useEffect, useState } from "react";
import { ensureAudio, setMuted } from "@/app/lib/sound";
import { PixelIcon } from "@/app/components/PixelIcon";
import { useT } from "@/app/lib/i18n";

export function SoundToggle() {
  const { t } = useT();
  const [on, setOn] = useState(true);

  useEffect(() => {
    const enabled = localStorage.getItem("arcade.sound") !== "off";
    setOn(enabled);
    setMuted(!enabled);

    // Desbloquea el audio con la primera interaccion (regla de los navegadores).
    function first() {
      ensureAudio();
      window.removeEventListener("pointerdown", first);
    }
    window.addEventListener("pointerdown", first);
    return () => window.removeEventListener("pointerdown", first);
  }, []);

  function toggle() {
    const next = !on;
    setOn(next);
    localStorage.setItem("arcade.sound", next ? "on" : "off");
    setMuted(!next);
    ensureAudio();
  }

  // Sin slider: el volumen lo regula el usuario desde su SO (PC/celular).
  // Control "fantasma": el único CTA del header es conectar la wallet.
  return (
    <button
      onClick={toggle}
      type="button"
      title={t(on ? "sound.off" : "sound.on")}
      aria-label={t(on ? "sound.off" : "sound.on")}
      className="min-h-11 min-w-11 rounded-md text-base text-(--color-muted-2) transition hover:bg-(--color-surface-2) hover:text-(--color-text)"
    >
      <PixelIcon name={on ? "sound" : "mute"} className="align-middle" />
    </button>
  );
}
