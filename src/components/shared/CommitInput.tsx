"use client";

import { useEffect, useState, type InputHTMLAttributes } from "react";

type CommitInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "onBlur"> & {
  value: string;
  onCommit: (value: string) => void;
};

/**
 * Text input that keeps its own draft and only reports it on blur or Enter — so a setting is
 * saved once, not on every keystroke.
 */
export function CommitInput({ value, onCommit, onKeyDown, ...rest }: CommitInputProps) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);

  const commit = () => {
    if (draft !== value) onCommit(draft.trim());
  };

  return (
    <input
      type="text"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") commit();
        onKeyDown?.(e);
      }}
      {...rest}
    />
  );
}
