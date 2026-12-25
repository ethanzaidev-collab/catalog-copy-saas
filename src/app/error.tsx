"use client";

import { Narrow } from "@/ui/shell";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return (
    <Narrow title="This page could not be loaded">
      <p>Nothing was changed. Try again; if it keeps happening, check that the database is running.</p>
      <p className="mt-6">
        <button className="button" type="button" onClick={reset}>
          Try again
        </button>
      </p>
    </Narrow>
  );
}
