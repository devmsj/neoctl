// A session title as stored and listed: one line, at most 120 characters, without model control markup.
// Claude models with adaptive thinking sometimes echo a control marker such as
// `<thinking_mode>auto</thinking_mode>` or open their answer with a bare `<thinking_mode>` followed by
// their reasoning ("... Refine title: X"). Neither belongs in a title.

const MAX_TITLE_LENGTH = 120;
const CONTROL_NAMES = /^(?:thinking|reasoning|reflection|scratchpad|analysis|answer|title)$/i;
const isControlName = (name: string) => name.includes("_") || CONTROL_NAMES.test(name);
const PAIRED_TAG = /<\s*([A-Za-z][\w-]*)\b[^<>]*>([\s\S]*?)<\s*\/\s*\1\s*>/g;
const ANY_TAG = /<\s*\/?\s*([A-Za-z][\w-]*)\b[^<>]*>/g;
const TITLE_LABEL = /(?:\btitle\s*[:：]|标题\s*[:：])/gi;

export function cleanSessionTitle(raw: string | undefined): string | undefined {
  if (typeof raw !== "string") return undefined;
  let text = raw;
  let controlled = false;
  // A paired control tag goes with its content; other markup (a title about HTML) stays as written.
  text = text.replace(PAIRED_TAG, (match: string, name: string, inner: string) => {
    if (!isControlName(name)) return match;
    controlled = true;
    // <title>X</title> carries the answer itself.
    return /^(?:title|answer)$/i.test(name) ? ` ${inner} ` : " ";
  });
  // An unclosed control tag means reasoning leaked into the answer: keep what follows its last title label.
  if ([...text.matchAll(ANY_TAG)].some(match => isControlName(match[1]))) {
    controlled = true;
    const labels = [...text.matchAll(TITLE_LABEL)];
    const last = labels.at(-1);
    if (last?.index !== undefined) text = text.slice(last.index + last[0].length);
  }
  text = text.replace(ANY_TAG, (match, name: string) => (controlled || isControlName(name) ? " " : match));
  const normalized = text
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["'“”‘’`]+|["'“”‘’`]+$/g, "")
    .trim();
  return normalized ? normalized.slice(0, MAX_TITLE_LENGTH) : undefined;
}
