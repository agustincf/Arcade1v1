"use client";

import { useId, useLayoutEffect, useRef } from "react";

/** Ventana modal sobre el <dialog> del navegador: el foco queda adentro, Escape
 *  y el toque afuera la cierran, y al cerrar vuelve al botón que la abrió. No
 *  sirve para lo que abre la ventana de la wallet: un <dialog> va por encima de
 *  todo lo demás y la taparía. */
export function Dialog({
  title,
  onClose,
  children,
}: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={id}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      className="ventana"
    >
      <div className="win">
        <div className="win-title">
          <h2 id={id}>{title}</h2>
        </div>
        <div className="p-5">{children}</div>
      </div>
    </dialog>
  );
}
