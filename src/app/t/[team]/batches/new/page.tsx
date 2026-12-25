import type { Metadata } from "next";
import Link from "next/link";
import { operations } from "@/server/operations";
import { PageHead } from "@/ui/shell";
import { read } from "@/web/call";
import { BatchForm } from "./form";

export const metadata: Metadata = { title: "Start a batch" };

export default async function NewBatch({ params, searchParams }: PageProps<"/t/[team]/batches/new">) {
  const { team } = await params;
  const { import: wanted } = await searchParams;
  const file = typeof wanted === "string" ? await read(operations.getImport, team, { importId: wanted }) : null;
  const importId = file?.id ?? null;
  const { total, withCopy } = await read(operations.countProducts, team, { importId });
  if (total === 0) {
    return (
      <>
        <PageHead title="Start a batch" />
        <p>There are no products to write for yet.</p>
        <p className="mt-6">
          <Link className="button button-main" href={`/t/${team}/products/import`}>
            Import a product file
          </Link>
        </p>
      </>
    );
  }
  const sets = await read(operations.listRulesets, team, {});
  const { left, plan } = await read(operations.getUsage, team, {});
  const ready = await Promise.all(sets.map((set) => read(operations.checkReadiness, team, { rulesetId: set.id, importId })));
  return (
    <>
      <PageHead title="Start a batch" below={file ? `For the products from ${file.filename}` : "For the whole catalog"} />
      <BatchForm
        team={team}
        importId={importId}
        products={total}
        withCopy={withCopy}
        creditsLeft={left}
        plan={plan.name}
        sets={sets.map(({ id, name, channel, rules }, index) => ({ id, name, channel, rules, ready: ready[index]!.ready }))}
      />
    </>
  );
}
