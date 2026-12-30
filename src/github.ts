import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

export interface PullRequest { owner: string; repo: string; number: number }

export function parsePullRequest(text: string): PullRequest | undefined {
  const match = /^(?:https?:\/\/)?(?:www\.)?github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(text.trim());
  return match && !/^\.+$/.test(match[2]) ? { owner: match[1], repo: match[2], number: Number(match[3]) } : undefined;
}

export async function api(path: string): Promise<any> {
  const token = process.env.GITHUB_TOKEN;
  const response = await fetch(`https://api.github.com/${path}`, {
    headers: { accept: "application/vnd.github+json", "user-agent": "two-ravens", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(30_000),
  });
  if (response.ok) return response.json();
  if (response.status === 404) throw new Error("GitHub doesn't show that pull request. Private repositories need GITHUB_TOKEN.");
  if (response.status === 403 || response.status === 429) throw new Error("GitHub's request limit is used up. Set GITHUB_TOKEN or wait an hour.");
  throw new Error(`GitHub answered ${response.status} for ${path}`);
}

/** Says no before anything is downloaded. Three thousand files is also the most that GitHub itself lists for a pull request. */
export function refuseHuge({ changed_files = 0, additions = 0, deletions = 0 }: { changed_files?: number; additions?: number; deletions?: number }): void {
  if (changed_files > 3000) throw new Error(`This pull request is far too large to review: it changes ${changed_files.toLocaleString("en")} files and ${(additions + deletions).toLocaleString("en")} lines.`);
}

export interface FetchedPullRequest { title: string; project: string; repo: string; baseSha: string; headSha: string; description: string; author: string }

/** Downloads only the two versions a review compares, not the project's history. */
export async function fetchPullRequest(pull: PullRequest, cache: string): Promise<FetchedPullRequest> {
  const name = `repos/${pull.owner}/${pull.repo}`;
  const info = await api(`${name}/pulls/${pull.number}`);
  refuseHuge(info);
  const headSha: string = info.head.sha;
  // The branch point, so that later work on the main branch isn't taken for part of this change.
  const baseSha: string = (await api(`${name}/compare/${info.base.sha}...${headSha}?per_page=1`)).merge_base_commit.sha;
  const repo = join(cache, `${pull.owner}__${pull.repo}.git`);
  if (!existsSync(join(repo, "HEAD"))) {
    mkdirSync(repo, { recursive: true });
    execFileSync("git", ["init", "-q", "--bare", repo]);
  }
  execFileSync("git", ["-C", repo, "fetch", "-q", "--no-tags", "--depth", "1", `https://github.com/${pull.owner}/${pull.repo}.git`, baseSha, headSha], { stdio: ["ignore", "ignore", "inherit"] });
  return { title: `${pull.owner}/${pull.repo}#${pull.number}`, project: `${pull.owner}/${pull.repo}`, repo, baseSha, headSha, description: `${info.title}\n\n${info.body ?? ""}`.trim(), author: info.user?.login ?? "" };
}

/**
 * Posts the comment once. A hidden mark in it names the review, so if the process dies right after posting, the resumed
 * review finds the comment instead of posting it again.
 */
export async function postComment(pull: PullRequest, body: string, review: string, base = "https://api.github.com"): Promise<string> {
  const token = process.env.GITHUB_TOKEN;
  if (!token) throw new Error("Posting needs GITHUB_TOKEN. The comment is saved, so you can also paste it yourself.");
  const url = `${base}/repos/${pull.owner}/${pull.repo}/issues/${pull.number}/comments`;
  const headers = { accept: "application/vnd.github+json", "user-agent": "two-ravens", authorization: `Bearer ${token}` };
  const mark = `<!-- two-ravens: ${review} -->`;
  const before = await fetch(`${url}?per_page=100&sort=created&direction=desc`, { headers, signal: AbortSignal.timeout(30_000) });
  const known = before.ok ? ((await before.json()) as { body?: string; html_url: string }[]).find((comment) => comment.body?.includes(mark)) : undefined;
  if (known) return known.html_url;
  const response = await fetch(url, { method: "POST", headers, body: JSON.stringify({ body: `${body}\n${mark}` }), signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`GitHub refused the comment (${response.status})`);
  return ((await response.json()) as { html_url: string }).html_url;
}
