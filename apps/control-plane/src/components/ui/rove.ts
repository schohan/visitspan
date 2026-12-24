/** Arrow keys, Home and End move focus between the marks of one chart, so it takes a single Tab stop. */
export function rove(event: KeyboardEvent & { currentTarget: HTMLElement }) {
  const marks = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-mark]")];
  const at = marks.findIndex((mark) => mark === event.target);
  const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: marks.length - 1 }[event.key];
  if (at < 0 || next === undefined) return;
  event.preventDefault();
  marks[Math.max(0, Math.min(marks.length - 1, next))]?.focus();
}
