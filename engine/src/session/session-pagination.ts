import type { SessionSummary } from "./session-store.js";
import { isSessionFlag, type SessionFlag } from "./session-flags.js";

export interface SessionPageOptions {
  mode?: unknown;
  page?: unknown;
  pageSize?: unknown;
  q?: unknown;
  /** Only sessions last updated strictly before this instant (ISO string or epoch milliseconds). */
  before?: unknown;
  /** Only sessions with this flag, or with any flag (`any`). Unknown values do not filter. */
  flag?: unknown;
}

type ListedSession = Pick<SessionSummary, "sessionId" | "mode" | "title" | "updatedAt"> & { ownerUsername?: string; createdAt?: string; flag?: string; pinned?: boolean };

/** List order: pinned sessions first, each group by latest activity. */
export function compareListedSessions(a: ListedSession, b: ListedSession): number {
  return Number(b.pinned === true) - Number(a.pinned === true) || sessionActivityTime(b) - sessionActivityTime(a)
    || a.sessionId.localeCompare(b.sessionId) || (a.ownerUsername || "").localeCompare(b.ownerUsername || "");
}

/** Last activity used for ordering and time filters; unknown times sort last and count as oldest. */
export function sessionActivityTime(session: { updatedAt?: string; createdAt?: string }): number {
  return Date.parse(session.updatedAt || session.createdAt || "") || 0;
}

/** Accepts an ISO date/time or epoch milliseconds; anything else (including blanks) is no limit. */
export function parseSessionBefore(value: unknown): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const number = typeof value === "number" ? value : /^\d+$/.test(String(value).trim()) ? Number(String(value).trim()) : Date.parse(String(value));
  return Number.isFinite(number) && number > 0 ? number : undefined;
}

/** `any` or one of the flags; anything else (including blanks) is no flag filter. */
export function parseSessionFlagFilter(value: unknown): SessionFlag | "any" | undefined {
  return value === "any" || isSessionFlag(value) ? value : undefined;
}

/** Search, time and flag filters shared by the list pages and batch deletion, so a batch deletes what the list shows. */
export function filterSessions<T extends ListedSession>(sessions: T[], options: Pick<SessionPageOptions, "q" | "before" | "flag" | "mode"> = {}): T[] {
  const query = String(options.q ?? "").trim().toLocaleLowerCase();
  const before = parseSessionBefore(options.before);
  const flag = parseSessionFlagFilter(options.flag);
  return sessions.filter(session => (before === undefined || sessionActivityTime(session) < before)
    && (options.mode !== "butler" && options.mode !== "normal" || (session.mode ?? "normal") === options.mode)
    && (flag === undefined || (flag === "any" ? isSessionFlag(session.flag) : session.flag === flag)) && (!query || [
    session.title || "未命名会话", session.sessionId, session.ownerUsername, session.updatedAt, session.createdAt,
  ].some(value => String(value ?? "").toLocaleLowerCase().includes(query))));
}

/** Shared by the regular and administrator lists. Never restores session messages. */
export function paginateSessions<T extends ListedSession>(sessions: T[], options: SessionPageOptions = {}) {
  const integer = (value: unknown, fallback: number, max: number) => {
    const number = Number(value);
    return Number.isFinite(number) && number >= 1 ? Math.min(max, Math.floor(number)) : fallback;
  };
  const pageSize = integer(options.pageSize, 10, 100);
  const matches = filterSessions(sessions, options);
  matches.sort(compareListedSessions);
  const total = matches.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(integer(options.page, 1, Number.MAX_SAFE_INTEGER), totalPages);
  return { sessions: matches.slice((page - 1) * pageSize, page * pageSize), total, totalCount: sessions.length, page, pageSize, totalPages };
}

/** Omitted paging parameters preserve the legacy list API for older clients. */
export function sessionPageOptions(params: URLSearchParams): SessionPageOptions | undefined {
  if (!["page", "pageSize", "q", "before", "flag", "mode"].some(key => params.has(key))) return undefined;
  return { ...(params.has("mode") ? { mode: params.get("mode") } : {}), page: params.get("page"), pageSize: params.get("pageSize"), q: params.get("q"), before: params.get("before"), flag: params.get("flag") };
}
