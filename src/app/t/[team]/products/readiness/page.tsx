import type { Metadata } from "next";
import Link from "next/link";
import { operations } from "@/server/operations";
import { PageHead } from "@/ui/shell";
import { read } from "@/web/call";

export const metadata: Metadata = { title: "Missing product data" };

const number = (value: number) => value.toLocaleString("en-US");

export default async function Readiness({ params, searchParams }: PageProps<"/t/[team]/products/readiness">) {
  const { team } = await params;
  const { rules, import: file } = await searchParams;
  const importId = typeof file === "string" ? file : null;
  const sets = await read(operations.listRulesets, team, {});
  const report = await read(operations.checkReadiness, team, { rulesetId: typeof rules === "string" ? rules : null, importId });
  const query = (id: string) => new URLSearchParams({ rules: id, ...(importId ? { import: importId } : {}) }).toString();
  const lacking = report.total - report.ready;
  return (
    <>
      <PageHead title="Missing product data" below={`${number(report.ready)} of ${number(report.total)} products have what “${report.ruleset.name}” needs`}>
        {lacking > 0 && (
          <a className="button" href={`/t/${team}/products/readiness/export?${query(report.ruleset.id)}`} download>
            Download the list as CSV
          </a>
        )}
      </PageHead>
      <nav aria-label="Rules" className="mb-6 flex flex-wrap gap-x-6 gap-y-1">
        {sets.map((set) => (
          <Link
            key={set.id}
            href={`?${query(set.id)}`}
            aria-current={set.id === report.ruleset.id ? "true" : undefined}
            className="border-b-2 border-transparent py-1 no-underline hover:border-line aria-[current=true]:border-ink aria-[current=true]:font-semibold"
          >
            {set.name}
          </Link>
        ))}
      </nav>
      {lacking === 0 ? (
        <p>Nothing is missing.</p>
      ) : (
        <div className="grid gap-10 lg:grid-cols-[1fr_20rem]">
          <div className="overflow-x-auto bg-paper">
            <table className="stack w-full border-collapse text-left">
              <thead>
                <tr className="border-b-2 border-ink">
                  <th className="px-4 py-2 font-semibold">Product</th>
                  <th className="px-4 py-2 font-semibold">SKU</th>
                  <th className="px-4 py-2 font-semibold whitespace-nowrap">Met</th>
                  <th className="px-4 py-2 font-semibold">Missing</th>
                </tr>
              </thead>
              <tbody>
                {report.open.map((product) => (
                  <tr key={product.id} className="border-b border-line align-top">
                    <td className="px-4 py-2">{product.name}</td>
                    <td className="px-4 py-2 whitespace-nowrap text-muted max-sm:hidden">{product.sku}</td>
                    <td className="px-4 py-2 whitespace-nowrap">
                      {product.met} of {product.total}
                    </td>
                    <td className="stack-wide px-4 py-2 max-sm:text-muted">{product.missing.join("; ")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {lacking > report.open.length && <p className="hint px-4 py-3">The first {number(report.open.length)} are shown. The download has all of them.</p>}
          </div>
          <aside>
            <h2 className="mb-2">Most often missing</h2>
            <ul className="bg-paper">
              {report.gaps.map((gap) => (
                <li key={gap.what} className="flex justify-between gap-4 border-b border-line px-4 py-2 last:border-0">
                  <span>{gap.what}</span>
                  <span className="tabular-nums">{number(gap.value)}</span>
                </li>
              ))}
            </ul>
            <p className="hint mt-3">
              This counts requirements that are met. It says nothing about how good the copy will be. Add the rows to your file and import it again: nothing else is changed.
            </p>
          </aside>
        </div>
      )}
    </>
  );
}
