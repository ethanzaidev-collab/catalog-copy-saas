import "server-only";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { valueKind } from "@/core/gate/text";
import { recheck } from "../checking";
import { OperationError } from "../errors";
import { products } from "../schema";
import { EDITOR, gone, line, teamOperation, uuid } from "./core";

const MOST = 40;

/**
 * Something the shop's file does not say, but a person knows. It becomes a row of the product tag and can back
 * copy like any other row. Their name and how they know it stay with it.
 */
export const confirmFact = teamOperation({
  name: "facts.confirm",
  roles: EDITOR,
  input: z.strictObject({
    productId: uuid,
    label: line("what this is, for example Material", 80),
    value: line("the value", 500),
    note: line("how you know this", 200).refine((note) => note.length >= 5, "Say how you know this in a few words, for example “label on the box”."),
  }),
  run: async ({ tx, team, userId, audit }, { productId, label, value, note }) => {
    const [product] = await tx.select().from(products).where(and(eq(products.teamId, team.id), eq(products.id, productId))).for("update");
    if (!product) throw gone();
    if (valueKind(value) === "no") throw new OperationError("invalid", "A row that says “no” backs nothing. Leave it out, or write what is true instead.");
    const same = (other: string) => other.toLowerCase() === label.toLowerCase();
    const row = product.fields.findIndex((field) => same(field.label));
    if (row >= 0) {
      const field = product.fields[row]!;
      throw new OperationError("invalid", `Row ${row + 1} of the file already says “${field.label}: ${field.value}”. Correct it in the file and import that again.`);
    }
    if (product.confirmed.some((fact) => same(fact.label))) throw new OperationError("invalid", `There is already a confirmed row called “${label}”. Remove it first.`);
    if (product.confirmed.length >= MOST) throw new OperationError("invalid", `A product can have ${MOST} confirmed rows. Put the rest into the file.`);
    const highest = Math.max(0, ...product.confirmed.map((fact) => Number(fact.id.slice(1))));
    const fact = { id: `c${highest + 1}`, label, value, note, by: userId, at: new Date().toISOString() };
    await tx.update(products).set({ confirmed: [...product.confirmed, fact] }).where(and(eq(products.teamId, team.id), eq(products.id, productId)));
    await audit("fact.confirmed", productId, { sku: product.sku, label, value, note });
    return recheck(tx, team.id, userId, eq(products.id, productId));
  },
});

export const withdrawFact = teamOperation({
  name: "facts.withdraw",
  roles: EDITOR,
  input: z.strictObject({ productId: uuid, factId: z.string().regex(/^c\d{1,6}$/, "This row does not exist.") }),
  run: async ({ tx, team, userId, audit }, { productId, factId }) => {
    const [product] = await tx.select().from(products).where(and(eq(products.teamId, team.id), eq(products.id, productId))).for("update");
    const fact = product?.confirmed.find((item) => item.id === factId);
    if (!product || !fact) throw gone();
    await tx
      .update(products)
      .set({ confirmed: product.confirmed.filter((item) => item !== fact) })
      .where(and(eq(products.teamId, team.id), eq(products.id, productId)));
    await audit("fact.withdrawn", productId, { sku: product.sku, label: fact.label, value: fact.value });
    return recheck(tx, team.id, userId, eq(products.id, productId));
  },
});
