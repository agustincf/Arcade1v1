import type { Metadata } from "next";
import { NotFoundView } from "./NotFoundView";

// La página de "no existe" del sitio. Sin este archivo, Next mostraba la suya:
// blanca, en inglés y sin una salida.
export const metadata: Metadata = {
  title: "404",
  robots: { index: false, follow: false },
};

export default function NotFound() {
  return <NotFoundView />;
}
