import type { Metadata } from "next";
import Link from "next/link";
import { operations } from "@/server/operations";
import { inWords, valuesOf } from "@/ui/record";
import { PageHead } from "@/ui/shell";
import { read } from "@/web/call";

export const metadata: Metadata = { title: "Record" };

const when = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });

export default async function RecordPage({ params, searchParams }: PageProps<"/t/[team]/record">) {
  const { team } = await params;
  const { before } = await searchParams;
  const from = Number.parseInt(String(before ?? ""), 10);
  const { rows, older } = await read(operations.listRecord, team, { before: Number.isSafeInteger(from) && from > 0 ? from : null });
  return (
    <>
      <PageHead title="Record" below="Who did what in this team. Lines can be added here and nothing else: not even an owner can change or delete one.">
        <a className="button" href={`/t/${team}/record/export`} download>
          Download as CSV
        </a>
      </PageHead>
      <div className="overflow-x-auto bg-paper">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b-2 border-ink">
              <th className="px-4 py-2 font-semibold">When</th>
              <th className="px-4 py-2 font-semibold">Who</th>
              <th className="px-4 py-2 font-semibold">What</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const values = valuesOf(row.detail);
              return (
                <tr key={row.id} className="border-b border-line align-top">
                  <td className="px-4 py-2 whitespace-nowrap text-muted">{when.format(row.at)}</td>
                  <td className="px-4 py-2 whitespace-nowrap">{row.by}</td>
                  <td className="w-full px-4 py-2">
                    {inWords(row.action, row.detail)}
                    {values.length > 0 && (
                      <dl className="mt-1 grid gap-0.5">
                        {values.map(({ name, was, is }) => (
                          <div key={name} className="flex flex-wrap gap-x-2">
                            <dt className="text-muted">{name}</dt>
                            <dd>
                              {was !== undefined && (
                                <>
                                  <del className="text-muted">{was}</del>{" "}
                                </>
                              )}
                              {is}
                            </dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {(older !== null || before) && (
        <nav aria-label="Pages" className="mt-4 flex gap-6">
          {before && (
            <Link className="link" href={`/t/${team}/record`}>
              Newest
            </Link>
          )}
          {older !== null && (
            <Link className="link" href={`?before=${older}`}>
              Older
            </Link>
          )}
        </nav>
      )}
    </>
  );
}
