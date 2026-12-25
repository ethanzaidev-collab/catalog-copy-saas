import { z } from "zod";
import marketplace from "../../config/channels/marketplace.json";
import socialShop from "../../config/channels/social-shop.json";
import storefront from "../../config/channels/storefront.json";
import type { Channel } from "./types";

const channel = z.strictObject({
  id: z.string().regex(/^[a-z-]+$/),
  name: z.string().min(1),
  summary: z.string(),
  title: z.strictObject({ max: z.int().positive() }),
  bullets: z
    .strictObject({ min: z.int().min(0), max: z.int().positive(), maxLength: z.int().positive() })
    .refine((bullets) => bullets.min <= bullets.max, "min is larger than max"),
  description: z.strictObject({ max: z.int().positive() }),
  bannedTerms: z.array(z.string().min(1)),
});

export const CHANNELS: Channel[] = [storefront, marketplace, socialShop].map((file) => channel.parse(file));

export function findChannel(id: string): Channel | undefined {
  return CHANNELS.find((item) => item.id === id);
}
