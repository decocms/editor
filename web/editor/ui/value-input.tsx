// A value that is one line nearly always, and sometimes a key or a JSON of many. An `<input>` joins the lines of a pasted
// or a saved text, and the save then breaks the value. This is a `<textarea>` that acts as an input while there is one line.
import type { ComponentProps } from "react";

const MAX_ROWS = 8;
const selectAll = (el: HTMLTextAreaElement | null) => el?.select();
/** The text goes on from its end, as in an input. */
const toEnd = (el: HTMLTextAreaElement | null) => el?.setSelectionRange(el.value.length, el.value.length);

export function ValueInput({ value, onChange, selects, ...p }: { value: string; onChange(v: string): void; /** All of the text is selected at first, as a dialog does with an `<input>`. */ selects?: boolean } & Omit<ComponentProps<"textarea">, "value" | "onChange" | "rows" | "onKeyDown">) {
  const lines = value.split("\n").length;
  return (
    <textarea
      {...p}
      ref={selects ? selectAll : toEnd}
      rows={Math.min(lines, MAX_ROWS)}
      data-lines={lines > 1 ? "many" : "one"}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        // Enter sends the form, as in an input. In a text of many lines it is a new line; Shift+Enter always is.
        if (e.key !== "Enter" || e.shiftKey || lines > 1 || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.currentTarget.form?.requestSubmit();
      }}
    />
  );
}
