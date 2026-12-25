import type { Metadata } from "next";
import Link from "next/link";
import type { ImportReport } from "@/core/csv/read";
import { operations } from "@/server/operations";
import { Tag } from "@/ui/copy";
import { PageHead } from "@/ui/shell";
import { read } from "@/web/call";
import { MappingForm } from "./mapping";

export const metadata: Metadata = { title: "Check the import" };

const number = (value: number) => value.toLocaleString("en-US");

function Findings({ report, done }: { report: ImportReport; done: boolean }) {
  return (
    <section aria-label="What was found" className="grid gap-4">
      <p>
        {done ? "Imported" : "Can be imported"}: <strong>{number(report.accepted)}</strong> of {number(report.rows)} rows.
      </p>
      {report.skippedCount > 0 && (
        <div>
          <h2 className="mb-1">{number(report.skippedCount)} rows {done ? "were left out" : "will be left out"}</h2>
          <ul className="border-l-4 border-missing bg-paper">
            {report.skipped.map((problem) => (
              <li key={`${problem.line}-${problem.message}`} className="flex gap-3 border-b border-line px-3 py-1.5 last:border-0">
                <span className="hint w-16 shrink-0 leading-6">Line {problem.line}</span>
                <span>{problem.message}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {report.notesCount > 0 && (
        <details>
          <summary className="link w-fit">{number(report.notesCount)} rows with little to write from</summary>
          <ul className="mt-2 bg-paper">
            {report.notes.map((note) => (
              <li key={`${note.line}-${note.message}`} className="flex gap-3 border-b border-line px-3 py-1.5 last:border-0">
                <span className="hint w-16 shrink-0 leading-6">Line {note.line}</span>
                <span>{note.message}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

export default async function CheckImport({ params }: PageProps<"/t/[team]/products/import/[importId]">) {
  const { team, importId } = await params;
  const file = await read(operations.getImport, team, { importId });
  const done = file.status === "done";
  return (
    <>
      <PageHead title={done ? "Import finished" : "Check the columns"} below={`${file.filename}, read as ${file.encoding}`}>
        {done && (
          <Link className="button button-main" href={`/t/${team}/batches/new?import=${file.id}`}>
            Start a batch for these products
          </Link>
        )}
      </PageHead>
      {done ? (
        <div className="max-w-2xl">{file.report && <Findings report={file.report} done />}</div>
      ) : (
        <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_24rem]">
          <MappingForm team={team} importId={file.id} headers={file.headers} examples={file.examples} mapping={file.mapping} />
          <aside className="grid content-start gap-8">
            {file.report && <Findings report={file.report} done={false} />}
            {file.sample[0] && (
              <section>
                <h2 className="mb-3">The first product, as a tag</h2>
                <Tag facts={file.sample[0]} used={new Set()} />
              </section>
            )}
          </aside>
        </div>
      )}
    </>
  );
}
