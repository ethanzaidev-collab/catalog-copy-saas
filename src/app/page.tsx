import Link from "next/link";
import { redirect } from "next/navigation";
import { currentCaller } from "@/server/session";
import { SampleTag } from "@/ui/sample";
import { Wordmark } from "@/ui/shell";

export default async function Home() {
  if (await currentCaller()) redirect("/teams");
  return (
    <main className="mx-auto grid min-h-dvh max-w-page content-center gap-x-20 gap-y-14 px-6 py-12 xl:grid-cols-[minmax(0,1fr)_47rem] xl:items-center">
      <div>
        <Wordmark />
        <h1 className="mt-10 max-w-[16ch] text-[2.75rem] leading-[1.08] font-[680]">Product copy that sticks to your product data</h1>
        <p className="mt-5 max-w-[46ch] text-lg">
          Upload your catalog and get titles, bullets and descriptions for every channel. Each statement is tied to the row it comes from. What
          your data does not back is marked and waits for you.
        </p>
        <p className="mt-8">
          <Link className="button button-main" href="/sign-in">
            Sign in or create an account
          </Link>
        </p>
        <p className="hint mt-8 max-w-[46ch]">A personal demo project. All shops and products in it are invented.</p>
      </div>
      <SampleTag />
    </main>
  );
}
