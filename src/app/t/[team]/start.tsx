import Link from "next/link";

/** The first visit: three steps, the one to take now with its button, and what is done with what came of it. */
export function FirstSteps({ team, products }: { team: string; products: number }) {
  const base = `/t/${team}`;
  const imported = products > 0;
  const steps = [
    {
      title: "Import your products",
      text: imported ? `${products.toLocaleString("en-US")} ${products === 1 ? "product is" : "products are"} in the catalog.` : "A CSV file from your shop or spreadsheet. Any columns will do: you say what they mean.",
      done: imported,
      action: imported ? undefined : { href: `${base}/products/import`, label: "Import a product file" },
    },
    {
      title: "Look at the rules",
      text: "Three sets came with the team: how long a title may be, how it should sound, which words to avoid. You can start with them as they are.",
      done: false,
      quiet: { href: `${base}/rules`, label: "See the rules" },
    },
    {
      title: "Start a batch",
      text: "Copy for all products and one channel: newly written, or what your shop shows today, put through the check.",
      done: false,
      action: imported ? { href: `${base}/batches/new`, label: "Start a batch" } : undefined,
    },
  ];
  return (
    <ol className="max-w-3xl divide-y divide-line bg-paper">
      {steps.map(({ title, text, done, action, quiet }, index) => (
        <li key={title} className="grid grid-cols-[1.75rem_1fr] gap-x-4 px-5 py-5 sm:grid-cols-[1.75rem_1fr_auto] sm:items-center">
          <span className={`self-start text-2xl leading-7 font-semibold ${done || action ? "text-thread" : "text-muted"}`}>{index + 1}</span>
          <div>
            <h2 className={done ? "stitch" : ""}>
              {title}
              {done && <span className="sr-only">, done</span>}
            </h2>
            <p className="mt-0.5 max-w-[52ch] text-muted">{text}</p>
          </div>
          {(action ?? quiet) && (
            <p className="col-start-2 mt-3 sm:col-start-3 sm:mt-0">
              {action ? (
                <Link className="button button-main" href={action.href}>
                  {action.label}
                </Link>
              ) : (
                <Link className="link" href={quiet!.href}>
                  {quiet!.label}
                </Link>
              )}
            </p>
          )}
        </li>
      ))}
    </ol>
  );
}
