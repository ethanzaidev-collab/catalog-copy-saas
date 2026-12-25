"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export function TeamNav({ slug }: { slug: string }) {
  const path = usePathname();
  const base = `/t/${slug}`;
  const links = [
    { href: base, label: "Batches", here: path === base || path.startsWith(`${base}/batches`) },
    { href: `${base}/products`, label: "Products", here: path.startsWith(`${base}/products`) },
    { href: `${base}/members`, label: "Members", here: path.startsWith(`${base}/members`) },
  ];
  return (
    <nav aria-label="Team" className="flex gap-1">
      {links.map(({ href, label, here }) => (
        <Link
          key={href}
          href={href}
          aria-current={here ? "page" : undefined}
          className="rounded-sm px-3 py-1.5 font-medium no-underline hover:bg-table aria-[current=page]:bg-table aria-[current=page]:font-semibold"
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
