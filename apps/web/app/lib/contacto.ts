// Cómo nos escriben. El mail público va por variable de entorno
// (NEXT_PUBLIC_CONTACT_EMAIL) y sin valor por defecto: mientras la casilla del
// dominio no exista, un mail inventado perdería los mensajes. Sin él, el
// contacto es un issue de GitHub, que es público (la página lo avisa).

const REPO_ISSUES = "https://github.com/agustincf/Arcade1v1/issues/new";

export type Contacto = { por: "mail" | "github"; href: string };

export function contacto(
  asunto: string,
  cuerpo: string,
  mail: string | undefined = process.env.NEXT_PUBLIC_CONTACT_EMAIL,
): Contacto {
  const a = encodeURIComponent(asunto);
  const dir = mail?.trim();
  if (dir) {
    // En un mailto: los saltos de línea van como CRLF (RFC 6068).
    const c = encodeURIComponent(cuerpo.replace(/\n/g, "\r\n"));
    return { por: "mail", href: `mailto:${dir}?subject=${a}&body=${c}` };
  }
  return { por: "github", href: `${REPO_ISSUES}?title=${a}&body=${encodeURIComponent(cuerpo)}` };
}
