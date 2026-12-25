import type { Metadata } from "next";
import { env } from "@/server/env";
import { Narrow } from "@/ui/shell";
import { SignInForm } from "./form";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignIn({ searchParams }: PageProps<"/sign-in">) {
  const { link } = await searchParams;
  const { host, port } = env().smtp;
  return (
    <Narrow title="Sign in">
      <SignInForm
        localMail={host === "127.0.0.1" && port === 8252}
        problem={link === "used" ? "This link was already used or has expired. Ask for a new one." : undefined}
      />
    </Narrow>
  );
}
