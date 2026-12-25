import type { Metadata } from "next";
import { operations } from "@/server/operations";
import { PageHead } from "@/ui/shell";
import { read } from "@/web/call";
import { UploadForm } from "./form";

export const metadata: Metadata = { title: "Import products" };

export default async function ImportPage({ params }: PageProps<"/t/[team]/products/import">) {
  const { team } = await params;
  // Asks for what only an editor may see, so a reviewer who types this address is turned away here, not after the upload.
  await read(operations.uploadLimits, team, {});
  return (
    <>
      <PageHead title="Import products" below="A header row, then one product per row. Nothing is saved to the catalog until you have checked the columns." />
      <UploadForm team={team} />
      <p className="hint mt-8 max-w-xl">
        To try it out, use <strong>data/demo-catalog.csv</strong> from the project folder. It has 200 invented products and 4 broken rows.
      </p>
    </>
  );
}
