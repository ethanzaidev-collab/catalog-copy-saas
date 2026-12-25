"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import type { PlanId } from "@/core/plans";
import { Problem } from "@/ui/shell";
import { choosePlan, manageBilling, refreshBilling } from "./actions";

interface PlansProps {
  team: string;
  plans: { id: PlanId; name: string; credits: number; price: number }[];
  current: PlanId;
  ending: boolean;
  mayChange: boolean;
}

export function Plans({ team, plans, current, ending, mayChange }: PlansProps) {
  const [busy, start] = useTransition();
  const [problem, setProblem] = useState("");
  const [asked, setAsked] = useState<PlanId>();
  const router = useRouter();
  const own = plans.find((plan) => plan.id === current)!;

  // The provider tells us about the change a moment later.
  useEffect(() => {
    if (!asked) return;
    const timer = setInterval(() => router.refresh(), 1000);
    const end = setTimeout(() => setAsked(undefined), 15_000);
    return () => {
      clearInterval(timer);
      clearTimeout(end);
    };
  }, [asked, router]);
  const settled = asked === "free" ? ending : asked === current && !ending;
  const waiting = asked !== undefined && !settled;

  const choose = (plan: PlanId) =>
    start(async () => {
      const result = await choosePlan(team, plan);
      if (!result.ok) return setProblem(result.message);
      setProblem("");
      if (result.data.checkout) window.location.assign(result.data.checkout);
      else setAsked(plan);
    });

  const label = (plan: (typeof plans)[number]) => {
    if (plan.id === current) return ending ? "Keep this plan" : null;
    if (plan.id === "free") return ending ? null : "End the paid plan";
    return plan.price > own.price ? `Upgrade to ${plan.name}` : `Change to ${plan.name}`;
  };
  return (
    <>
      <table className="w-full max-w-3xl border-collapse bg-paper text-left">
        <thead className="max-sm:sr-only">
          <tr className="border-b-2 border-ink">
            <th className="px-4 py-2 font-semibold">Plan</th>
            <th className="px-4 py-2 text-right font-semibold">Credits a month</th>
            <th className="px-4 py-2 text-right font-semibold">Price</th>
            <th className="px-4 py-2" />
          </tr>
        </thead>
        <tbody>
          {plans.map((plan) => {
            const action = label(plan);
            return (
              // On a phone each plan is a small block: name and price on one line, credits and button below.
              <tr key={plan.id} className="border-b border-line max-sm:grid max-sm:grid-cols-[1fr_auto] max-sm:items-center max-sm:gap-x-4 max-sm:px-4 max-sm:py-3">
                <td className="px-4 py-3 max-sm:p-0">
                  <span className="font-semibold">{plan.name}</span>
                  {plan.id === current && <span className="hint ml-3 whitespace-nowrap">your plan</span>}
                </td>
                <td className="px-4 py-3 text-right max-sm:order-3 max-sm:p-0 max-sm:text-left">
                  {plan.credits.toLocaleString("en-US")}
                  <span className="sm:hidden"> credits</span>
                </td>
                <td className="px-4 py-3 text-right max-sm:order-2 max-sm:p-0">{plan.price === 0 ? "Free" : `$${plan.price / 100} a month`}</td>
                <td className={`w-56 px-4 py-2 text-right max-sm:order-4 max-sm:w-auto max-sm:p-0 ${mayChange && action ? "max-sm:pt-2" : ""}`}>
                  {mayChange && action && (
                    <button type="button" className={`button ${plan.price > own.price ? "button-main" : ""}`} disabled={busy || waiting} onClick={() => choose(plan.id)}>
                      {action}
                    </button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {waiting && (
        <p role="status" className="mt-3">
          Waiting for the payment provider to confirm.
        </p>
      )}
      <div className="mt-3 max-w-3xl">
        <Problem>{problem}</Problem>
      </div>
      {mayChange ? (
        <p className="hint mt-3 max-w-3xl">A larger plan counts at once and is charged for the rest of the period. A smaller one starts with the next period; until then the team keeps the credits it has paid for.</p>
      ) : (
        <p className="hint mt-3">Only an owner can change the plan.</p>
      )}
    </>
  );
}

export function Manage({ team }: { team: string }) {
  const [busy, start] = useTransition();
  const [problem, setProblem] = useState("");
  return (
    <>
      <button
        type="button"
        className="button"
        disabled={busy}
        onClick={() =>
          start(async () => {
            const result = await manageBilling(team);
            if (result.ok) window.location.assign(result.data.url);
            else setProblem(result.message);
          })
        }
      >
        Card and invoices
      </button>
      {problem && <Problem>{problem}</Problem>}
    </>
  );
}

/** Shown between coming back from the checkout page and hearing from the provider. */
export function Refresh({ team }: { team: string }) {
  const router = useRouter();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), 1000);
    const late = setTimeout(() => setSlow(true), 8_000);
    return () => {
      clearInterval(timer);
      clearTimeout(late);
    };
  }, [router]);
  return (
    <div role="status" className="mb-6 flex max-w-3xl flex-wrap items-center gap-4 border-l-4 border-thread bg-paper px-4 py-3">
      <p>Thank you. Your credits are added as soon as the payment provider confirms.</p>
      {slow && (
        <button type="button" className="button" onClick={() => void refreshBilling(team)}>
          Ask the provider now
        </button>
      )}
    </div>
  );
}
