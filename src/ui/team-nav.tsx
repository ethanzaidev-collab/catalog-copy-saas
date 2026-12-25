"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export function TeamNav({ slug, owner }: { slug: string; owner: boolean }) {
  const path = usePathname();
  const base = `/t/${slug}`;
  const links = [
    { href: base, label: "Batches", here: path === base || path.startsWith(`${base}/batches`) },
    { href: `${base}/products`, label: "Products", here: path.startsWith(`${base}/products`) },
    { href: `${base}/rules`, label: "Rules", here: path.startsWith(`${base}/rules`) },
    { href: `${base}/usage`, label: "Usage", here: path.startsWith(`${base}/usage`) },
    { href: `${base}/members`, label: "Team", here: path.startsWith(`${base}/members`) },
    ...(owner ? [{ href: `${base}/record`, label: "Record", here: path.startsWith(`${base}/record`) }] : []),
  ];
  return (
    <nav aria-label="Team" className="-mx-1 flex flex-wrap max-sm:order-last max-sm:basis-full sm:mx-0 sm:gap-x-1">
      {links.map(({ href, label, here }) => (
        <Link
          key={href}
          href={href}
          aria-current={here ? "page" : undefined}
          className="rounded-sm px-1 py-1.5 font-medium max-sm:text-[0.875rem] sm:px-3 no-underline hover:bg-table aria-[current=page]:bg-table aria-[current=page]:font-semibold"
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
