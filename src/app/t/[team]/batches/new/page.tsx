import type { Metadata } from "next";
import Link from "next/link";
import { CHANNELS } from "@/core/channels";
import { operations } from "@/server/operations";
import { PageHead } from "@/ui/shell";
import { read } from "@/web/call";
import { BatchForm } from "./form";

export const metadata: Metadata = { title: "Write new copy" };

export default async function NewBatch({ params, searchParams }: PageProps<"/t/[team]/batches/new">) {
  const { team } = await params;
  const { import: wanted } = await searchParams;
  const file = typeof wanted === "string" ? await read(operations.getImport, team, { importId: wanted }) : null;
  const { total } = await read(operations.countProducts, team, { importId: file?.id ?? null });
  if (total === 0) {
    return (
      <>
        <PageHead title="Write new copy" />
        <p>There are no products to write for yet.</p>
        <p className="mt-6">
          <Link className="button button-main" href={`/t/${team}/products/import`}>
            Import a product file
          </Link>
        </p>
      </>
    );
  }
  return (
    <>
      <PageHead title="Write new copy" below={file ? `For the products from ${file.filename}` : "For the whole catalog"} />
      <BatchForm team={team} importId={file?.id ?? null} products={total} channels={CHANNELS} />
    </>
  );
}
