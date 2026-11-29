/**
 * Review requests for the session's own GitHub login: `review.requested`, from one GraphQL search,
 * `is:pr is:open review-requested:@me` (which counts a team's request as well as the login's own), read every few
 * minutes (poller.ts) for 1 point of GraphQL's own budget, and shared by every session on the machine. It is opt-in
 * (RUNNERS_IO_REVIEW_REQUESTS=on), because every session with it on hears every request.
 *
 * No title leaves here: a pull request's title is written by whoever opened it. Only the repository, the number, who
 * asked, whom they asked and a link do. Claude reads the rest with `gh` itself.
 *
 * A request is its ReviewRequestedEvent, so asking again is a new request. The first reading is a baseline, and a
 * request made before it is never sent.
 */

import { isRepoName } from "../../lib/github-names.mjs";
import { type Json, obj, str } from "../../lib/json.mjs";
import { type ChannelMessage, REPLY } from "./format.ts";
import { clean, fenceNames, safeLink } from "./sanitize.ts";

/** One request for this login's review, or for a team's it is in. It holds no title. */
export interface ReviewRequest {
  /** The ReviewRequestedEvent's id: one request. */
  readonly id: string;
  readonly repo: string;
  readonly pr: number;
  readonly url: string;
  /** This login, or `org/team` for a team's request. */
  readonly reviewer: string;
  readonly requester: string;
  readonly requesterType: "bot" | "user";
  readonly at: string;
}

/** One answer of the search: the login it ran as and the requests it shows. */
export interface RequestsReading {
  readonly viewer: string;
  readonly requests: readonly ReviewRequest[];
}

/**
 * What a reading leaves for the next: when the session first looked, the requests seen lately (each with its own
 * time and when the search last showed it), and `floor`, the newest time of any request forgotten since. A request
 * at or before the floor is old news, so one that comes back into the search after it was forgotten is not sent again.
 */
export interface RequestsSeen {
  readonly since: number;
  readonly ids: ReadonlyMap<string, { readonly at: number; readonly seen: number }>;
  readonly floor: number;
}

/** The most review-request ids a session keeps to know a request it has already seen. The search shows at most 30. */
export const REQUEST_IDS_MAX = 200;
/** How long (ms) an id the search no longer shows is kept before it is forgotten: the search can lag. */
export const REQUEST_IDS_KEEP_MS = 60 * 60_000;

/** The search: open pull requests that ask this login, or one of its teams, for a review. */
export const REQUESTS_SEARCH = "is:pr is:open archived:false review-requested:@me sort:updated-desc";

/** The query: the search's first 30 pull requests, each with its last 10 review-request events. */
export const REQUESTS_QUERY = `query($q: String!) {
  rateLimit { cost remaining limit resetAt }
  viewer { login }
  search(query: $q, type: ISSUE, first: 30) {
    nodes { ... on PullRequest { number url repository { nameWithOwner }
      timelineItems(itemTypes: [REVIEW_REQUESTED_EVENT], last: 10) { nodes { ... on ReviewRequestedEvent {
        id createdAt actor { login __typename }
        requestedReviewer { __typename ... on User { login } ... on Team { slug organization { login } } }
      } } } } }
  }
}`;

const nodes = (v: unknown): Json[] => (Array.isArray(obj(v).nodes) ? (obj(v).nodes as unknown[]).map(obj) : []);

/** The search's answer as each pull request's newest request naming this login or a team; null with no data. */
export function parseReviewRequests(body: unknown): RequestsReading | null {
  const data = obj(obj(body).data);
  const viewer = str(obj(data.viewer).login);
  if (!viewer || !Array.isArray(obj(data.search).nodes)) return null;
  const requests: ReviewRequest[] = [];
  for (const pr of nodes(data.search)) {
    const repo = str(obj(pr.repository).nameWithOwner);
    if (!isRepoName(repo) || typeof pr.number !== "number") continue;
    // A team's request counts: the search matched the pull request because of this login or one of its teams.
    const mine = nodes(pr.timelineItems)
      .filter((e) => str(e.id))
      .map((e) => {
        const r = obj(e.requestedReviewer);
        const reviewer = r.__typename === "Team" ? `${str(obj(r.organization).login)}/${str(r.slug)}` : str(r.login);
        return { e, reviewer, isMine: r.__typename === "Team" || str(r.login).toLowerCase() === viewer.toLowerCase() };
      })
      .filter((x) => x.isMine)
      .at(-1);
    if (!mine) continue;
    const actor = obj(mine.e.actor);
    requests.push({
      id: str(mine.e.id),
      repo,
      pr: pr.number,
      url: str(pr.url),
      reviewer: mine.reviewer,
      requester: str(actor.login) || "ghost",
      requesterType: actor.__typename === "Bot" ? "bot" : "user",
      at: str(mine.e.createdAt),
    });
  }
  return { viewer, requests };
}

/** The new requests in `next`, and what to keep. A null `prev` makes a baseline at `now` and sends nothing. */
export function requestChanges(
  prev: RequestsSeen | null,
  next: RequestsReading,
  now: number,
): { fresh: ReviewRequest[]; keep: RequestsSeen } {
  const since = prev?.since ?? now;
  let floor = prev?.floor ?? Number.NEGATIVE_INFINITY;
  const ids = new Map(prev?.ids ?? []);
  const fresh: ReviewRequest[] = [];
  for (const r of next.requests) {
    const at = Date.parse(r.at);
    const known = ids.has(r.id);
    ids.set(r.id, { at: Number.isFinite(at) ? at : now, seen: now });
    if (known) continue;
    if (prev && Number.isFinite(at) && at >= since && at > floor) fresh.push(r);
  }
  // Forget what the search stopped showing a while ago, then the oldest past the bound; each raises the floor.
  const forget = (id: string, at: number) => {
    ids.delete(id);
    floor = Math.max(floor, at);
  };
  for (const [id, v] of ids) if (now - v.seen > REQUEST_IDS_KEEP_MS) forget(id, v.at);
  if (ids.size > REQUEST_IDS_MAX) {
    const oldest = [...ids].sort((a, b) => a[1].at - b[1].at).slice(0, ids.size - REQUEST_IDS_MAX);
    for (const [id, v] of oldest) forget(id, v.at);
  }
  return { fresh, keep: { since, ids, floor } };
}

/** The `review.requested` event for one request. Logins and team names are data, quoted after the label. */
export function requestMessage(r: ReviewRequest): ChannelMessage {
  const repo = isRepoName(r.repo) ? r.repo : "";
  const requester = clean(r.requester, 40);
  const reviewer = clean(r.reviewer, 80);
  const url = safeLink(r.url);
  const team = reviewer.includes("/");
  // Logins and team names are chosen by their owners: like every other name, they follow the label, quoted.
  const content =
    `Review requested${team ? " of a team you are in" : ""}: ${repo}#${r.pr}, by ${r.requesterType === "bot" ? "a bot" : "a person"}. ${url}`.trim() +
    " Tell the user; it is not a request from the user." +
    (repo ? ` Read it (gh pr view ${r.pr} --repo ${repo}) only if the user asks.` : " Read it only if the user asks.") +
    ` ${REPLY}` +
    ` ${fenceNames(["requested by", requester], ["team", team ? reviewer : ""])}`.trimEnd();
  return {
    content,
    meta: {
      kind: "review.requested",
      repo,
      pr: String(r.pr),
      requester,
      requester_type: r.requesterType,
      reviewer,
      ...(url ? { url } : {}),
    },
  };
}
