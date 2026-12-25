"use client";

import Link from "next/link";
import { useActionState, useState, useTransition } from "react";
import type { RuleSet } from "@/core/ruleset";
import type { Channel } from "@/core/types";
import { TONES } from "@/ui/rules";
import { Problem } from "@/ui/shell";
import type { FormState } from "./actions";

interface Props {
  back: string;
  name: string;
  rules: RuleSet;
  /** More than one: the channel can still be chosen. */
  channels: Channel[];
  save: (state: FormState, form: FormData) => Promise<FormState>;
  archive?: () => Promise<FormState>;
}

export function RulesForm({ back, name, rules, channels, save, archive }: Props) {
  const [state, submit, busy] = useActionState(save, {});
  const [channel, setChannel] = useState(channels.find((item) => item.id === rules.channel) ?? channels[0]!);
  const [values, setValues] = useState({
    titleMax: String(rules.title.max),
    bulletsMin: String(rules.bullets.min),
    bulletsMax: String(rules.bullets.max),
    bulletLength: String(rules.bullets.maxLength),
    descriptionMax: String(rules.description.max),
  });
  const [problem, setProblem] = useState("");
  const [archiving, start] = useTransition();
  const choose = (id: string) => {
    const next = channels.find((item) => item.id === id)!;
    setChannel(next);
    setValues({
      titleMax: String(next.title.max),
      bulletsMin: String(next.bullets.min),
      bulletsMax: String(next.bullets.max),
      bulletLength: String(next.bullets.maxLength),
      descriptionMax: String(next.description.max),
    });
  };
  const limit = (key: keyof typeof values, label: string, low: number, high: number, note: string) => (
    <div>
      <label className="label" htmlFor={key}>
        {label}
      </label>
      <input
        className="field max-w-32"
        id={key}
        name={key}
        type="number"
        inputMode="numeric"
        required
        min={low}
        max={high}
        value={values[key]}
        onChange={(event) => setValues({ ...values, [key]: event.target.value })}
      />
      <p className="hint mt-1">{note}</p>
    </div>
  );
  return (
    <form action={submit} className="grid gap-8">
      <div className="grid items-start gap-x-16 gap-y-8 xl:grid-cols-2">
        <div className="grid gap-8">
          <div className="grid gap-5 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="name">
            Name
              </label>
              <input className="field" id="name" name="name" defaultValue={name} required maxLength={60} />
            </div>
            <div>
              <label className="label" htmlFor="channel">
            Channel
              </label>
              {channels.length > 1 ? (
            <select className="field" id="channel" name="channel" value={channel.id} onChange={(event) => choose(event.target.value)}>
              {channels.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          ) : (
            <>
              <input type="hidden" name="channel" value={channel.id} />
              <p className="py-2">{channel.name}</p>
            </>
          )}
            </div>
          </div>
          <fieldset>
            <legend className="mb-1 text-lg font-semibold">Limits</legend>
            <p className="mb-4 max-w-[65ch] text-muted">You can be stricter than the channel, not looser. Copy outside these limits cannot be approved, whatever the reason.</p>
            <div className="grid gap-5 sm:grid-cols-3">
              {limit("titleMax", "Title, characters", 10, channel.title.max, `The channel allows ${channel.title.max}`)}
              {limit("descriptionMax", "Description, characters", 40, channel.description.max, `The channel allows ${channel.description.max}`)}
              {limit("bulletLength", "One bullet, characters", 20, channel.bullets.maxLength, `The channel allows ${channel.bullets.maxLength}`)}
              {limit("bulletsMin", "Fewest bullets", channel.bullets.min, channel.bullets.max, `The channel asks for ${channel.bullets.min}`)}
              {limit("bulletsMax", "Most bullets", channel.bullets.min, channel.bullets.max, `The channel allows ${channel.bullets.max}`)}
            </div>
            {channel.bannedTerms.length > 0 && <p className="hint mt-4">Never allowed on this channel: {channel.bannedTerms.join(", ")}.</p>}
          </fieldset>
        </div>
        <div className="grid gap-8">
          <fieldset>
            <legend className="mb-2 text-lg font-semibold">How should it sound?</legend>
            <div className="grid gap-px bg-line sm:grid-cols-3">
              {TONES.map((tone) => (
                <label key={tone.value} className="flex cursor-pointer gap-3 bg-paper px-4 py-3 has-[:checked]:bg-thread-soft">
                  <input type="radio" name="tone" value={tone.value} defaultChecked={tone.value === rules.tone} className="mt-1.5 self-start accent-thread" />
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
            <input className="field" id="avoid" name="avoid" defaultValue={rules.avoid.join(", ")} placeholder="journey, curated" />
            <p className="hint mt-1">Separate them with commas. Copy that contains one of them does not pass.</p>
          </div>
          <div>
            <label className="label" htmlFor="sample">
          A few lines you like (optional)
            </label>
            <textarea className="field" id="sample" name="sample" rows={3} maxLength={2000} defaultValue={rules.sample} />
            <p className="hint mt-1">Used as an example of style, never as a source of facts.</p>
          </div>
        </div>
      </div>
      <Problem>{state.problem ?? problem}</Problem>
      <div className="flex flex-wrap gap-3">
        <button className="button button-main" disabled={busy || archiving}>
          {busy ? "Saving" : "Save the rules"}
        </button>
        <Link className="button" href={back}>
          Cancel
        </Link>
        {archive && (
          <button
            type="button"
            className="button ml-auto"
            disabled={busy || archiving}
            onClick={() =>
              start(async () => {
                setProblem((await archive()).problem ?? "");
              })
            }
          >
            Archive this set
          </button>
        )}
      </div>
    </form>
  );
}
