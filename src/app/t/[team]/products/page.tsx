import type { Metadata } from "next";
import Link from "next/link";
import { operations } from "@/server/operations";
import { PageHead } from "@/ui/shell";
import { read, readOwn } from "@/web/call";

export const metadata: Metadata = { title: "Products" };
const PAGE = 50;

export default async function Products({ params, searchParams }: PageProps<"/t/[team]/products">) {
  const { team } = await params;
  const query = await searchParams;
  const search = typeof query.search === "string" ? query.search.slice(0, 100) : "";
  const page = Math.min(10_000, Math.max(1, Number.parseInt(String(query.page ?? "1"), 10) || 1));
  const { total, rows } = await read(operations.listProducts, team, { search, page });
  const me = await readOwn(operations.me, {});
  const mayImport = me.teams.find((item) => item.slug === team)?.role !== "reviewer";
  const link = (next: number) => `?${new URLSearchParams({ ...(search ? { search } : {}), page: String(next) })}`;

  if (total === 0 && !search) {
    return (
      <>
        <PageHead title="Products" />
        <div className="max-w-xl">
          <p>No products yet. Export your catalog as CSV from your shop or spreadsheet and import it here. Any columns will do: you decide what they mean in the next step.</p>
          {mayImport && (
            <p className="mt-6">
              <Link className="button button-main" href={`/t/${team}/products/import`}>
                Import a product file
              </Link>
            </p>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      <PageHead title="Products" below={`${total.toLocaleString("en-US")} ${search ? "found" : "in the catalog"}`}>
        <form className="flex gap-2 max-sm:w-full">
          <label className="sr-only" htmlFor="search">
            Search products
          </label>
          <input className="field sm:w-64" id="search" name="search" type="search" defaultValue={search} placeholder="Name, SKU or category" />
          <button className="button">Search</button>
        </form>
        <Link className="button" href={`/t/${team}/products/readiness`}>
          What is missing
        </Link>
        {mayImport && (
          <Link className="button" href={`/t/${team}/products/import`}>
            Import a file
          </Link>
        )}
      </PageHead>
      {rows.length === 0 ? (
        <p>No product matches “{search}”.</p>
      ) : (
        <div className="overflow-x-auto bg-paper">
          <table className="stack w-full border-collapse text-left">
            <thead>
              <tr className="border-b-2 border-ink">
                <th className="px-4 py-2 font-semibold">SKU</th>
                <th className="px-4 py-2 font-semibold">Name</th>
                <th className="px-4 py-2 font-semibold">Category</th>
                <th className="px-4 py-2 text-right font-semibold">Rows on the tag</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-line">
                  <td className="px-4 py-2 whitespace-nowrap max-sm:text-muted">{row.sku}</td>
                  <td className="stack-first stack-wide px-4 py-2">{row.name}</td>
                  <td className="px-4 py-2 text-muted">{row.category}</td>
                  <td className="px-4 py-2 text-right max-sm:hidden">{row.details}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {total > PAGE && (
        <nav aria-label="Pages" className="mt-4 flex items-center gap-4">
          {page > 1 && (
            <Link className="link" href={link(page - 1)}>
              Previous
            </Link>
          )}
          <span className="hint">
            {(page - 1) * PAGE + 1} to {Math.min(page * PAGE, total)} of {total.toLocaleString("en-US")}
          </span>
          {page * PAGE < total && (
            <Link className="link" href={link(page + 1)}>
              Next
            </Link>
          )}
        </nav>
      )}
    </>
  );
}
