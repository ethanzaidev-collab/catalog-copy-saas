"use client";

import { useState, useTransition } from "react";
import type { Mapping } from "@/core/csv/read";
import { Problem } from "@/ui/shell";
import { commitImport } from "../actions";

type Use = "sku" | "name" | "category" | "description" | "currentTitle" | "currentBullets" | "currentDescription" | "row" | "skip";
const USES: [Use, string][] = [
  ["sku", "SKU"],
  ["name", "Product name"],
  ["category", "Category"],
  ["description", "Notes to write from"],
  ["row", "A row on the tag"],
  ["currentTitle", "Shop copy: title"],
  ["currentBullets", "Shop copy: bullets"],
  ["currentDescription", "Shop copy: description"],
  ["skip", "Leave out"],
];
/** Any number of columns can have one of these uses. */
const SHARED: Use[] = ["row", "skip", "currentBullets"];

function usesFrom(mapping: Mapping, count: number): Use[] {
  return Array.from({ length: count }, (_, index) => {
    if (mapping.sku === index) return "sku";
    if (mapping.name === index) return "name";
    if (mapping.category === index) return "category";
    if (mapping.description === index) return "description";
    if (mapping.currentTitle === index) return "currentTitle";
    if (mapping.currentDescription === index) return "currentDescription";
    if (mapping.currentBullets.includes(index)) return "currentBullets";
    return mapping.attributes.includes(index) ? "row" : "skip";
  });
}

export function MappingForm({ team, importId, headers, examples, mapping }: { team: string; importId: string; headers: string[]; examples: string[]; mapping: Mapping }) {
  const [uses, setUses] = useState(() => usesFrom(mapping, headers.length));
  const [problem, setProblem] = useState<string>();
  const [busy, start] = useTransition();

  const choose = (index: number, use: Use) =>
    setUses((current) =>
      // Only one column can be the SKU, the name and so on: the one that had this use becomes a plain row.
      current.map((old, position) => (position === index ? use : old === use && !SHARED.includes(use) ? "row" : old)),
    );

  const save = () =>
    start(async () => {
      const at = (use: Use) => uses.indexOf(use);
      const maybe = (use: Use) => (at(use) < 0 ? null : at(use));
      const every = (use: Use) => uses.flatMap((own, index) => (own === use ? [index] : []));
      const result = await commitImport(team, importId, {
        sku: at("sku"),
        name: at("name"),
        category: maybe("category"),
        description: maybe("description"),
        attributes: every("row"),
        currentTitle: maybe("currentTitle"),
        currentBullets: every("currentBullets"),
        currentDescription: maybe("currentDescription"),
      });
      if (result?.problem) setProblem(result.problem);
    });

  const ready = uses.includes("sku") && uses.includes("name");
  return (
    <div className="grid gap-5">
      <p className="max-w-[70ch]">
        Rows on the tag are what copy may say. Shop copy is what your shop shows today: it can be checked against the tag, and it never counts as a fact.
      </p>
      <table className="w-full table-fixed border-collapse bg-paper text-left">
        <thead>
          <tr className="border-b-2 border-ink">
            <th className="px-4 py-2 font-semibold">Column in your file</th>
            <th className="px-4 py-2 font-semibold max-sm:hidden">First value in it</th>
            <th className="px-4 py-2 font-semibold">Use it as</th>
          </tr>
        </thead>
        <tbody>
          {headers.map((header, index) => (
            <tr key={header} className="border-b border-line">
              <td className="px-4 py-1.5">
                <label htmlFor={`use-${index}`}>{header}</label>
              </td>
              <td className="max-w-0 truncate px-4 py-1.5 text-muted max-sm:hidden">{examples[index]}</td>
              <td className="px-4 py-1.5">
                <select id={`use-${index}`} className="field min-h-0 py-1" value={uses[index]} onChange={(event) => choose(index, event.target.value as Use)}>
                  {USES.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Problem>{problem}</Problem>
      {!ready && <p>Choose one column as the SKU and one as the product name.</p>}
      <p>
        <button className="button button-main" type="button" disabled={busy || !ready} onClick={save}>
          {busy ? "Importing" : "Import these products"}
        </button>
      </p>
    </div>
  );
}
