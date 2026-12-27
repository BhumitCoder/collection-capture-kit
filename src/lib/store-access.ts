/**
 * Rules for visiting a store politely: what its robots.txt asks for, and how to tell a person
 * plainly when a store does not let automatic visitors in. Nothing here tries to get past a check.
 */

export type RobotsRules = {
  sitemaps: string[];
  crawlDelaySeconds: number;
};

const APP_ROBOTS_NAME = "studiovault";
const MAX_CRAWL_DELAY_SECONDS = 30;

export function parseRobotsTxt(text: string): RobotsRules {
  const sitemaps: string[] = [];
  const delays = new Map<string, number>();
  let agents: string[] = [];
  let readingAgents = false;

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    const separator = line.indexOf(":");
    if (separator < 1) continue;
    const field = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();

    if (field === "sitemap") {
      if (value) sitemaps.push(value);
    } else if (field === "user-agent") {
      if (!readingAgents) agents = [];
      readingAgents = true;
      agents.push(value.toLowerCase());
    } else {
      readingAgents = false;
      const seconds = Number.parseFloat(value);
      if (field === "crawl-delay" && Number.isFinite(seconds) && seconds > 0) {
        for (const agent of agents) delays.set(agent, seconds);
      }
    }
  }

  const delay = delays.get(APP_ROBOTS_NAME) ?? delays.get("*") ?? 0;
  return { sitemaps, crawlDelaySeconds: Math.min(MAX_CRAWL_DELAY_SECONDS, delay) };
}

const BOT_CHECK_TITLE =
  /<title[^>]*>\s*(?:just a moment|attention required|access denied|access to this page has been denied|verify(?:ing)? you are (?:a )?human|are you (?:a )?human|robot or human|security check|pardon our interruption)/i;
const BOT_CHECK_MARKUP =
  /_Incapsula_Resource|captcha-delivery\.com|px-captcha|\/_sec\/cp_challenge|cf-chl-|awsWafCookieDomainList/i;
/** Real shop pages can mention these services too, so only a nearly empty page counts. */
const BOT_CHECK_MAX_CHARS = 30_000;

export type StoreRefusal = {
  message: string;
  /** The store may answer a later visit. A login page will not change by waiting. */
  canRetry: boolean;
  /** What gave the refusal away, so that a wrong guess of ours can be told from a real one. */
  sign?: "header" | "title" | "small-page" | undefined;
};

export function describeStoreRefusal(page: {
  status: number;
  html: string;
  mitigated?: string | null;
}): StoreRefusal | null {
  if (page.status === 429) {
    return {
      message: "This store limits how often it can be visited. Wait a few minutes, then try again.",
      canRetry: true,
    };
  }
  if (page.status === 401) {
    return {
      message: "This store page needs a login, so the app can't read it.",
      canRetry: false,
    };
  }
  const sign =
    page.mitigated === "challenge"
      ? "header"
      : BOT_CHECK_TITLE.test(page.html)
        ? "title"
        : page.html.length < BOT_CHECK_MAX_CHARS && BOT_CHECK_MARKUP.test(page.html)
          ? "small-page"
          : undefined;
  if (sign) {
    return {
      sign,
      message:
        "The store's protection against automatic visitors stopped the app. Wait a few minutes, then try again. If it keeps happening, this store doesn't allow automatic downloads.",
      canRetry: true,
    };
  }
  if (page.status === 403) {
    return {
      message:
        "The store refused this page (error 403). This can happen after many visits in a short time. Wait a minute, then try again.",
      canRetry: true,
    };
  }
  return null;
}
