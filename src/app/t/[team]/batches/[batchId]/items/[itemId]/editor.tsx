"use client";

import { useState } from "react";
import { sentences } from "@/core/gate/text";
import { descriptionText, lengthOf, type Copy } from "@/core/types";
import type { Item } from "./review";

interface EditorProps {
  copy: Copy;
  channel: Item["channel"];
  busy: boolean;
  onSave: (copy: Copy) => void;
  onCancel: () => void;
}

export function Editor({ copy, channel, busy, onSave, onCancel }: EditorProps) {
  const [title, setTitle] = useState(copy.title.text);
  const [bullets, setBullets] = useState(copy.bullets.map((bullet) => bullet.text).join("\n"));
  const [description, setDescription] = useState(descriptionText(copy));
  const list = bullets.split("\n").map((line) => line.trim()).filter(Boolean);
  const count = (length: number, max: number | undefined) => (
    <p className={`hint mt-1 ${max !== undefined && length > max ? "font-semibold text-missing" : ""}`}>
      {length} of {max} characters
    </p>
  );
  const longest = Math.max(0, ...list.map(lengthOf));
  return (
    <form
      className="grid max-w-[46rem] gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        const plain = (text: string) => ({ text, sources: [] });
        onSave({ title: plain(title), bullets: list.map(plain), description: sentences(description).map(plain) });
      }}
    >
      <div>
        <label className="label" htmlFor="title">
          Title
        </label>
        <input id="title" className="field text-lg" value={title} onChange={(event) => setTitle(event.target.value)} autoFocus />
        {count(lengthOf(title), channel?.title.max)}
      </div>
      <div>
        <label className="label" htmlFor="bullets">
          Bullets, one per line
        </label>
        <textarea id="bullets" className="field" rows={Math.max(3, list.length + 1)} value={bullets} onChange={(event) => setBullets(event.target.value)} />
        <p className={`hint mt-1 ${channel && (longest > channel.bullets.maxLength || list.length > channel.bullets.max) ? "font-semibold text-missing" : ""}`}>
          {list.length} of {channel?.bullets.max} bullets, the longest has {longest} of {channel?.bullets.maxLength} characters
        </p>
      </div>
      <div>
        <label className="label" htmlFor="description">
          Description
        </label>
        <textarea id="description" className="field" rows={6} value={description} onChange={(event) => setDescription(event.target.value)} />
        {count(lengthOf(description), channel?.description.max)}
      </div>
      <p className="hint">What you write goes through the same check.</p>
      <p className="flex gap-3">
        <button className="button button-main" disabled={busy}>
          {busy ? "Checking" : "Save and check"}
        </button>
        <button type="button" className="button" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </p>
    </form>
  );
}
