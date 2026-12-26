import Image from "next/image";
import Link from "next/link";
import { StatusPill, type StatusTone } from "@/components/invizo/ui/status-pill";

export type AddressPlateProps = {
  street: string;
  area: string;
  /** One status word, already translated. Left out where the deal's own state stands beside the plate. */
  status?: string;
  tone?: StatusTone;
  /** Already written with its currency. */
  price: string;
  photo?: string | null;
  noPhoto: string;
  href?: string;
  /** For a page outside the CRM, so the work in progress stays open. */
  newTab?: boolean;
};

/** A property looks the same wherever it appears: deals, viewings, conversations, calls, offers and the visitor's chat. */
export function AddressPlate({ street, area, status, tone, price, photo, noPhoto, href, newTab }: AddressPlateProps) {
  return (
    <span className="address-plate">
      {photo ? (
        // The street next to it names the property, so the picture adds no name of its own.
        <Image className="address-plate-photo" src={photo} alt="" width={56} height={56} unoptimized />
      ) : (
        <span className="address-plate-photo">{noPhoto}</span>
      )}
      <span className="address-plate-text">
        {href ? (
          <Link
            className="address-plate-street"
            href={href}
            {...(newTab ? { target: "_blank", rel: "noopener noreferrer" } : {})}
          >
            {street}
          </Link>
        ) : (
          <span className="address-plate-street">{street}</span>
        )}
        {area ? <span className="muted">{area}</span> : null}
        <span className="address-plate-facts">
          {status ? <StatusPill tone={tone}>{status}</StatusPill> : null}
          <span className="num">{price}</span>
        </span>
      </span>
    </span>
  );
}
