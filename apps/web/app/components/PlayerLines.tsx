import { shortAddress } from "@/app/lib/wallet";

/** Un jugador en dos renglones: arriba quién es, abajo su dirección y qué tipo
 *  de cuenta es. En una sola línea, a 360 px, se cortaba el nombre del rival. */
export function PlayerLines({
  address,
  name,
  avatar,
  tag,
}: {
  address: string;
  name?: string;
  avatar?: string;
  tag?: string;
}) {
  const sub = [name ? shortAddress(address) : null, tag].filter(Boolean).join(" · ");
  return (
    <span className="block min-w-0">
      <span
        className={`block truncate text-sm font-medium text-(--color-muted-bright) ${name ? "" : "font-mono"}`}
      >
        {name ? `${avatar ?? ""} ${name}`.trim() : shortAddress(address)}
      </span>
      {sub && (
        <span className="block truncate font-mono text-xs text-(--color-muted-3)">{sub}</span>
      )}
    </span>
  );
}
