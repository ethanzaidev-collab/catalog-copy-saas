"use client";

import { useState, useTransition } from "react";
import type { Mapping } from "@/core/csv/read";
import { Problem } from "@/ui/shell";
import { commitImport } from "../actions";

type Use = "sku" | "name" | "category" | "description" | "row" | "skip";
const USES: [Use, string][] = [
  ["sku", "SKU"],
  ["name", "Product name"],
  ["category", "Category"],
  ["description", "Description"],
  ["row", "A row on the tag"],
  ["skip", "Leave out"],
];

function usesFrom(mapping: Mapping, count: number): Use[] {
  return Array.from({ length: count }, (_, index) => {
    if (mapping.sku === index) return "sku";
    if (mapping.name === index) return "name";
    if (mapping.category === index) return "category";
    if (mapping.description === index) return "description";
    return mapping.attributes.includes(index) ? "row" : "skip";
  });
}

export function MappingForm({ team, importId, headers, mapping }: { team: string; importId: string; headers: string[]; mapping: Mapping }) {
  const [uses, setUses] = useState(() => usesFrom(mapping, headers.length));
  const [problem, setProblem] = useState<string>();
  const [busy, start] = useTransition();

  const choose = (index: number, use: Use) =>
    setUses((current) =>
      // Only one column can be the SKU, the name and so on: the one that had this use becomes a plain row.
      current.map((old, position) => (position === index ? use : old === use && use !== "row" && use !== "skip" ? "row" : old)),
    );

  const save = () =>
    start(async () => {
      const at = (use: Use) => uses.indexOf(use);
      const result = await commitImport(team, importId, {
        sku: at("sku"),
        name: at("name"),
        category: at("category") < 0 ? null : at("category"),
        description: at("description") < 0 ? null : at("description"),
        attributes: uses.flatMap((use, index) => (use === "row" ? [index] : [])),
      });
      if (result?.problem) setProblem(result.problem);
    });

  const ready = uses.includes("sku") && uses.includes("name");
  return (
    <div className="grid gap-5">
      <table className="w-full border-collapse bg-paper text-left">
        <thead>
          <tr className="border-b-2 border-ink">
            <th className="px-4 py-2 font-semibold">Column in your file</th>
            <th className="px-4 py-2 font-semibold">Use it as</th>
          </tr>
        </thead>
        <tbody>
          {headers.map((header, index) => (
            <tr key={header} className="border-b border-line">
              <td className="px-4 py-1.5">
                <label htmlFor={`use-${index}`}>{header}</label>
              </td>
              <td className="px-4 py-1.5">
                <select id={`use-${index}`} className="field min-h-0 max-w-56 py-1" value={uses[index]} onChange={(event) => choose(index, event.target.value as Use)}>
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
