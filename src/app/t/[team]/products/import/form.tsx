"use client";

import { useActionState, useState } from "react";
import { Problem } from "@/ui/shell";
import { uploadFile } from "./actions";

export function UploadForm({ team }: { team: string }) {
  const [state, submit, busy] = useActionState(uploadFile.bind(null, team), {});
  const [name, setName] = useState("");
  return (
    <form action={submit} className="grid max-w-xl gap-5">
      <Problem>{state.problem}</Problem>
      <div className="border-2 border-dashed border-[#8591a4] bg-paper px-6 py-10 text-center has-[:focus-visible]:border-thread">
        <label htmlFor="file" className="button">
          Choose a CSV file
        </label>
        <input id="file" name="file" type="file" accept=".csv,.tsv,.txt,text/csv" className="sr-only" onChange={(event) => setName(event.target.files?.[0]?.name ?? "")} />
        <p className="mt-3 text-muted">{name || "Up to 5 MB and 5,000 products"}</p>
      </div>
      <p>
        <button className="button button-main" disabled={busy || !name}>
          {busy ? "Reading the file" : "Upload and check"}
        </button>
      </p>
    </form>
  );
}
