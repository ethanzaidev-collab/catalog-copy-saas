import Link from "next/link";
import { Narrow } from "@/ui/shell";

export default function NotFound() {
  return (
    <Narrow title="Nothing to see at this address">
      <p>The page does not exist, or your account does not have access to it.</p>
      <p className="mt-6">
        <Link className="button" href="/teams">
          Go to your teams
        </Link>
      </p>
    </Narrow>
  );
}
