import Link from "next/link";
import type { ReactNode } from "react";

export function Wordmark() {
  return (
    <span className="text-lg font-bold [font-stretch:118%]">
      <span className="underline decoration-thread decoration-2 underline-offset-[5px]">Fact</span>seam
    </span>
  );
}

/** Pages outside a team: one column, one task. */
export function Narrow({ title, children }: { title: string; children: ReactNode }) {
  return (
    <main className="mx-auto max-w-md px-5 py-14">
      <p className="mb-10">
        <Link href="/" className="no-underline">
          <Wordmark />
        </Link>
      </p>
      <h1 className="mb-4">{title}</h1>
      {children}
    </main>
  );
}

export function PageHead({ title, children, below }: { title: string; children?: ReactNode; below?: ReactNode }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div>
        <h1>{title}</h1>
        {below && <div className="mt-1 text-muted">{below}</div>}
      </div>
      {children && <div className="flex flex-wrap gap-3">{children}</div>}
    </header>
  );
}

export function Problem({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p role="alert" className="border-l-4 border-missing bg-missing-soft px-3 py-2 text-ink">
      {children}
    </p>
  );
}
