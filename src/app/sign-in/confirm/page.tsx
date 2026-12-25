import type { Metadata } from "next";
import { Narrow } from "@/ui/shell";
import { confirm } from "../actions";

export const metadata: Metadata = { title: "Confirm sign-in" };

/** Opening the link does nothing yet. Mail scanners open links too, and this one works only once. */
export default async function Confirm({ searchParams }: PageProps<"/sign-in/confirm">) {
  const { token } = await searchParams;
  return (
    <Narrow title="One more click">
      <p>Continue only if you asked for this link yourself.</p>
      <form action={confirm} className="mt-6">
        <input type="hidden" name="token" value={typeof token === "string" ? token : ""} />
        <button className="button button-main">Sign in to Factseam</button>
      </form>
    </Narrow>
  );
}
