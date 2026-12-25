"use client";

import { useActionState } from "react";
import type { Channel } from "@/core/types";
import { Problem } from "@/ui/shell";
import { startBatch } from "./actions";

const TONES = [
  { value: "plain", name: "Plain", example: "“A simple choice for every day.”" },
  { value: "warm", name: "Warm", example: "“A good friend for slow mornings.”" },
  { value: "crisp", name: "Crisp", example: "“No extras, just what you need.”" },
];

interface Props {
  team: string;
  importId: string | null;
  products: number;
  channels: Channel[];
}

export function BatchForm({ team, importId, products, channels }: Props) {
  const [state, submit, busy] = useActionState(startBatch.bind(null, team, importId), {});
  return (
    <form action={submit} className="grid max-w-3xl gap-8">
      <fieldset>
        <legend className="mb-2 text-lg font-semibold">Where will the copy be used?</legend>
        <div className="divide-y divide-line bg-paper">
          {channels.map((channel, index) => (
            <label key={channel.id} className="grid cursor-pointer grid-cols-[auto_1fr] gap-x-3 px-4 py-3 has-[:checked]:bg-thread-soft">
              <input type="radio" name="channel" value={channel.id} defaultChecked={index === 0} className="mt-1.5 self-start accent-thread" />
              <span>
                <span className="font-semibold">{channel.name}</span>
                <span className="block">{channel.summary}</span>
                <span className="hint block">
                  Title up to {channel.title.max} characters, {channel.bullets.min === 0 ? "up to" : `${channel.bullets.min} to`} {channel.bullets.max} bullets of{" "}
                  {channel.bullets.maxLength}, description up to {channel.description.max}.
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-2 text-lg font-semibold">How should it sound?</legend>
        <div className="grid gap-px bg-line sm:grid-cols-3">
          {TONES.map((tone, index) => (
            <label key={tone.value} className="flex cursor-pointer gap-3 bg-paper px-4 py-3 has-[:checked]:bg-thread-soft">
              <input type="radio" name="tone" value={tone.value} defaultChecked={index === 0} className="mt-1.5 self-start accent-thread" />
              <span>
                <span className="font-semibold">{tone.name}</span>
                <span className="hint block">{tone.example}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>
      <div>
        <label className="label" htmlFor="avoid">
          Words your brand never uses
        </label>
        <input className="field" id="avoid" name="avoid" placeholder="journey, curated" />
        <p className="hint mt-1">Separate them with commas. Copy that contains one of them does not pass.</p>
      </div>
      <div>
        <label className="label" htmlFor="sample">
          A few lines you like (optional)
        </label>
        <textarea className="field" id="sample" name="sample" rows={3} maxLength={2000} />
        <p className="hint mt-1">Used as an example of style, never as a source of facts.</p>
      </div>
      <Problem>{state.problem}</Problem>
      <p>
        <button className="button button-main" disabled={busy}>
          {busy ? "Starting" : `Write copy for ${products.toLocaleString("en-US")} ${products === 1 ? "product" : "products"}`}
        </button>
      </p>
    </form>
  );
}
