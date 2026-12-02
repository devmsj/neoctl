// Turns provider search prose into one plain snippet per source. Shared by the tool (model output) and the page
// projection (older records), so both show the same text.

export interface CleanSearchResult {
  title: string;
  url: string;
  snippet?: string;
  published?: string;
}

const SNIPPET_CHARS = 600;
const TRACKING_PARAM = /^(utm_[a-z]+|ref_src|fbclid|gclid)$/iu;

/** Drop tracking parameters (OpenAI adds utm_source=openai to every cited URL). */
export function cleanSearchUrl(url: string): string {
  try {
    const parsed = new URL(url);
    let changed = false;
    for (const key of [...parsed.searchParams.keys()]) if (TRACKING_PARAM.test(key)) { parsed.searchParams.delete(key); changed = true; }
    return changed ? parsed.toString().replace(/\?$/u, "") : url;
  } catch {
    return url;
  }
}

/**
 * The snippet without what the result already states: list numbering, the title line, "URL:" lines, labels such
 * as "Snippet:", markdown emphasis, and citation links back to the same source.
 */
export function cleanSearchSnippet(text: string | undefined, title = "", url = "", maxChars = SNIPPET_CHARS): string | undefined {
  if (!text) return undefined;
  const normalizedTitle = plain(title).toLowerCase();
  const lines = text
    .replace(/\(\s*\[[^\]]*\]\([^)]*\)\s*\)/gu, "")      // ([host](url)) citation markers
    .replace(/\[([^\]]*)\]\((?:https?:)?[^)]*\)/gu, "$1")  // inline links keep their text
    .split(/\r?\n/u)
    .map((line) => line
      .replace(/^\s*(?:\d+[.)]|[-*•])\s+/u, "")
      .replace(/^\s*(?:\*\*|__)?\s*(?:snippet|summary|description|摘要)\s*[:：]\s*(?:\*\*|__)?\s*/iu, "")
      .trim())
    .filter((line) => line && !/^(?:\*\*|__)?\s*(?:url|link|source|来源|链接)\s*[:：]/iu.test(line))
    .filter((line) => {
      const value = plain(line).toLowerCase();
      return !(normalizedTitle && (value === normalizedTitle || (value.length <= normalizedTitle.length + 8 && value.includes(normalizedTitle))));
    });
  const snippet = withoutEchoedLead(plain(lines.join(" ")).replace(/\s+/gu, " ").trim(), normalizedTitle, url);
  if (!snippet) return undefined;
  return snippet.length <= maxChars ? snippet : `${snippet.slice(0, maxChars).trimEnd()}…`;
}

/**
 * Search models often open each source with "<title> — #123 <summary>". The part before the dash repeats the
 * title, and an issue/PR number right after it repeats the URL; keep only the summary.
 */
function withoutEchoedLead(snippet: string, normalizedTitle: string, url: string): string {
  const dash = /\s[—–]\s/u.exec(snippet);
  if (!dash) return snippet;
  const lead = snippet.slice(0, dash.index).trim().toLowerCase();
  let rest = snippet.slice(dash.index + dash[0].length).trim();
  const number = /^#(\d+)\b[\s:：.,-]*/u.exec(rest);
  const numberEchoesSource = !!number && (normalizedTitle.includes(`#${number[1]}`) || new RegExp(`/${number[1]}(?:[/?#]|$)`, "u").test(url));
  // A lead that is the title, or any short heading followed by the source's own #number, is a header line.
  const leadIsHeader = lead.length >= 4 && ((!!normalizedTitle && normalizedTitle.includes(lead)) || (numberEchoesSource && lead.length <= 200));
  if (!leadIsHeader) return snippet;
  if (numberEchoesSource) rest = rest.slice(number![0].length).trim();
  return rest || snippet;
}

function plain(value: string): string {
  return value.replace(/\*\*|__|`/gu, "").replace(/^\s*#+\s*/u, "").trim();
}
