/**
 * Tells which photos and videos on a product page belong to the product itself.
 *
 * A store page also carries menus, banners, pop-ups and other products. This file only reads where
 * each picture sits on the page; the caller decides which ones to keep.
 */

type PageElement = {
  tag: string;
  attrs: string;
  start: number;
  /** Where the element closes. Unclosed elements reach to the end of their parent. */
  end: number;
  parent: PageElement | null;
};

export type PageMediaTag = {
  tag: string;
  /** The whole opening tag, as the store wrote it. */
  html: string;
  attrs: string;
  /** Inside a menu, header, footer, banner, pop-up or a list of other products. */
  outsideProduct: boolean;
  /** Inside a block that the store itself names as its photo gallery. */
  inGallery: boolean;
  /** Address of the link around it, if any. */
  linkHref: string | null;
  /** Steps from the product's title up to the first block that holds both. Lower is closer. */
  titleDistance: number;
  /** That block is the page itself, so sharing it with the title says nothing. */
  sharesOnlyPage: boolean;
};

export type ProductPageMedia = {
  tags: PageMediaTag[];
  /** Bodies of the page's own scripts, without structured data. */
  scripts: string[];
};

const VOID_TAGS = new Set(
  "area base br col embed hr img input link meta param source track wbr".split(" "),
);
const PAGE_LEVEL_TAGS = new Set(["html", "body", "main"]);
const CHROME_TAGS = new Set(["nav", "header", "footer", "aside", "dialog"]);
const CHROME_ROLES = new Set(["navigation", "banner", "contentinfo", "dialog", "complementary"]);

// Lengths are capped so that a page with a stray quote can't slow the reading down.
const TAG_PATTERN =
  /<!--[\s\S]*?-->|<(\/?)([a-z][\w:-]*)((?:"[^"]{0,60000}"|'[^']{0,60000}'|[^'">]){0,4000})>/gi;

const CHROME_NAME =
  /^(?:(?:js|site|main|page|top|sub|mobile|desktop|global|shop|sticky|fixed|mega|primary|secondary)[-_]*)*(?:nav|navbar|navigation|menu|megamenu|header|footer|breadcrumbs?|topbar|minicart|drawer|flyout|popup|newsletter|cookie|announcement)(?:$|[-_])/i;
const CHROME_NAME_ANYWHERE =
  /mega-?_?menu|newsletter|pop-?up|flyout|swatch|size-?_?guide|promo(?:tion)?(?:$|[-_])|(?:^|[-_])banners?(?:$|[-_])|instagram|testimonial|(?:^|[-_])reviews?(?:$|[-_])|payment-?_?(?:icon|method)/i;
const OTHER_PRODUCTS_NAME =
  /related|recommend|up-?sell|cross-?_?sell|similar|recently|also-?_?(?:like|bought|view)|you-?_?may|complete-?_?the|pairs?-?_?with|best-?_?sell/i;
const OTHER_PRODUCTS_HEADING =
  /you (?:may|might) (?:also )?(?:like|love)|related|recommended|similar|recently viewed|(?:also|others|customers) (?:like|love|bought|viewed)|complete (?:the|your) (?:look|set)|pairs? (?:well )?with|more (?:from|like)|best ?sellers?|shop (?:the|our|by|similar)|explore|discover|collections|follow us|as seen|our (?:story|promise|craft|values)|about us|why (?:choose|shop|buy)|how (?:it|we|they)/i;
const GALLERY_NAME =
  /galler|fotorama|photoswipe|(?:product|pdp|main|item)[-_]*(?:detail[-_]*)?(?:image|img|photo|picture|media|slider|carousel|swiper|zoom|thumb|viewer)|(?:image|img|photo|media|thumb(?:nail)?s?)[-_]*(?:slider|carousel|swiper|viewer|zoom|list|wrap|container|stack|grid)|(?:^|[-_])pdp[-_].*(?:image|media|photo|slider|carousel)/i;

function readName(attrs: string, name: string): string {
  const match = attrs.match(
    new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i"),
  );
  return match ? (match[1] ?? match[2] ?? match[3] ?? "") : "";
}

function plainText(html: string): string {
  return html
    .replace(/<[^>]*>/g, " ")
    .replace(/&[a-z#\d]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function wordsOf(text: string): string[] {
  return text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

/** Share of the wanted words that the text holds, from 0 to 1. */
export function wordOverlap(text: string, wanted: string): number {
  const target = new Set(wordsOf(wanted));
  if (target.size === 0) return 0;
  const present = new Set(wordsOf(text));
  let hits = 0;
  for (const word of target) if (present.has(word)) hits += 1;
  return hits / target.size;
}

function parseElements(html: string): { elements: PageElement[]; scripts: string[] } {
  const elements: PageElement[] = [];
  const scripts: string[] = [];
  const open: PageElement[] = [];
  const pattern = new RegExp(TAG_PATTERN.source, TAG_PATTERN.flags);

  for (let match = pattern.exec(html); match; match = pattern.exec(html)) {
    const tag = match[2]?.toLowerCase();
    if (!tag) continue;
    if (match[1]) {
      let at = open.length - 1;
      while (at >= 0 && open[at]?.tag !== tag) at -= 1;
      if (at < 0) continue;
      for (const element of open.splice(at)) element.end = match.index;
      continue;
    }
    const attrs = match[3] ?? "";
    if (tag === "script" || tag === "style" || tag === "textarea") {
      const bodyStart = pattern.lastIndex;
      const closing = new RegExp(`</${tag}\\s*>`, "gi");
      closing.lastIndex = bodyStart;
      const close = closing.exec(html);
      if (tag === "script" && !/ld\+json/i.test(readName(attrs, "type"))) {
        scripts.push(html.slice(bodyStart, close?.index ?? html.length));
      }
      pattern.lastIndex = close ? closing.lastIndex : html.length;
      continue;
    }
    const element: PageElement = {
      tag,
      attrs,
      start: match.index,
      end: html.length,
      parent: open.at(-1) ?? null,
    };
    elements.push(element);
    if (VOID_TAGS.has(tag) || (attrs.endsWith("/") && tag !== "a")) {
      element.end = pattern.lastIndex;
    } else {
      open.push(element);
    }
  }
  return { elements, scripts };
}

function ancestorsOf(element: PageElement): PageElement[] {
  const chain: PageElement[] = [];
  for (let current: PageElement | null = element; current; current = current.parent) {
    chain.push(current);
  }
  return chain;
}

/** The page's main title. Some stores also put their logo in an <h1>. */
function findTitle(html: string, elements: PageElement[], title: string): PageElement | null {
  const headings = elements.filter((element) => element.tag === "h1");
  let best: PageElement | null = null;
  let bestScore = -1;
  for (const heading of headings) {
    const score = wordOverlap(plainText(html.slice(heading.start, heading.end)), title);
    if (score > bestScore) {
      best = heading;
      bestScore = score;
    }
  }
  return best;
}

export function readProductPageMedia(html: string, title: string): ProductPageMedia {
  const { elements, scripts } = parseElements(html);
  const heading = findTitle(html, elements, title);
  const titleChain = heading ? ancestorsOf(heading) : [];
  const holdsTitle = new Set(titleChain);

  // Everything from a heading like "You may also like" up to the next heading of the same rank.
  const headings = elements.filter((element) => /^h[1-6]$/.test(element.tag));
  const otherProducts: Array<{ from: number; to: number }> = [];
  for (const [index, candidate] of headings.entries()) {
    if (candidate === heading) continue;
    const isAbout = (element: PageElement) =>
      OTHER_PRODUCTS_HEADING.test(plainText(html.slice(element.start, element.end)));
    if (!isAbout(candidate)) continue;
    let scope: PageElement = candidate;
    while (
      scope.parent &&
      !holdsTitle.has(scope.parent) &&
      !PAGE_LEVEL_TAGS.has(scope.parent.tag)
    ) {
      scope = scope.parent;
    }
    const scopeEnd = scope === candidate ? (candidate.parent?.end ?? html.length) : scope.end;
    const next = headings
      .slice(index + 1)
      .find(
        (element) => element === heading || (element.tag <= candidate.tag && !isAbout(element)),
      );
    otherProducts.push({
      from: candidate.start,
      to: Math.min(scopeEnd, next?.start ?? html.length),
    });
  }

  const placeCache = new Map<PageElement, { outside: boolean; gallery: boolean }>();
  const placeOf = (element: PageElement): { outside: boolean; gallery: boolean } => {
    const known = placeCache.get(element);
    if (known) return known;
    const above = element.parent ? placeOf(element.parent) : { outside: false, gallery: false };
    const names = `${readName(element.attrs, "class")} ${readName(element.attrs, "id")}`
      .split(/\s+/)
      .filter(Boolean);
    const label = readName(element.attrs, "aria-label");
    // A block that holds the product's title is about the product, whatever its name says.
    const canJudge = !holdsTitle.has(element) && !PAGE_LEVEL_TAGS.has(element.tag);
    const gallery =
      above.gallery ||
      (canJudge && (names.some((name) => GALLERY_NAME.test(name)) || /galler/i.test(label)));
    const outside =
      above.outside ||
      (canJudge &&
        (CHROME_TAGS.has(element.tag) ||
          CHROME_ROLES.has(readName(element.attrs, "role").toLowerCase()) ||
          names.some(
            (name) =>
              CHROME_NAME.test(name) ||
              CHROME_NAME_ANYWHERE.test(name) ||
              OTHER_PRODUCTS_NAME.test(name),
          ) ||
          OTHER_PRODUCTS_HEADING.test(label)));
    const place = { outside, gallery };
    placeCache.set(element, place);
    return place;
  };

  const tags: PageMediaTag[] = [];
  for (const element of elements) {
    const isMedia = /^(?:img|source|video|iframe)$/.test(element.tag);
    if (
      !isMedia &&
      !/\.(?:jpe?g|png|webp|avif|mp4|webm|mov|m4v)|vimeo|youtube/i.test(element.attrs)
    ) {
      continue;
    }
    const chain = ancestorsOf(element);
    const shared = chain.find((ancestor) => holdsTitle.has(ancestor));
    const link = chain.find((ancestor) => ancestor.tag === "a");
    const place = placeOf(element);
    tags.push({
      tag: element.tag,
      html: `<${element.tag}${element.attrs}>`,
      attrs: element.attrs,
      outsideProduct:
        place.outside ||
        otherProducts.some(({ from, to }) => element.start > from && element.start < to),
      inGallery: place.gallery,
      linkHref: link ? readName(link.attrs, "href") || null : null,
      titleDistance: shared ? titleChain.indexOf(shared) : Number.POSITIVE_INFINITY,
      sharesOnlyPage: !shared || PAGE_LEVEL_TAGS.has(shared.tag),
    });
  }
  return { tags, scripts };
}

function squash(text: string): string {
  return text.toLowerCase().replace(/[^a-z\d]+/g, "");
}

/** Codes that this product's own files are likely named after, longest first. */
export function productFileCodes(input: { pathSegments: string[]; ids: string[] }): string[] {
  const codes = new Set<string>();
  const add = (raw: string) => {
    const code = squash(raw);
    const digits = code.replace(/\D/g, "").length;
    const isArticleCode = code.length >= 6 && digits >= 3 && digits < code.length;
    const isLongNumber = code.length >= 6 && digits === code.length;
    if (isArticleCode || isLongNumber) codes.add(code);
  };
  for (const raw of [...input.ids, ...input.pathSegments]) {
    if (raw.length > 120) continue;
    const parts = raw.split(/[-_.\s]+/).filter(Boolean);
    if (parts.length >= 3 && !/\d{4,}/.test(raw)) {
      // A name such as "gold-tennis-bracelet". One common word alone would match too much.
      const name = squash(raw);
      if (name.length >= 12) codes.add(name);
      continue;
    }
    add(raw);
    // "RING10187-PL4" is the platinum version of "RING10187".
    if (parts.length > 1 && parts.length <= 4 && parts[0] && /\d{3,}/.test(parts[0])) add(parts[0]);
  }
  return [...codes].sort((a, b) => b.length - a.length);
}

export function fileNameHasCode(url: string, codes: string[]): boolean {
  let path: string;
  try {
    path = decodeURIComponent(new URL(url).pathname);
  } catch {
    return false;
  }
  return codes.some((code) => {
    if (!/^\d+$/.test(code)) return squash(path).includes(code);
    return new RegExp(`(?:^|\\D)${code}(?:\\D|$)`).test(path);
  });
}

export function textHasCode(text: string, codes: string[]): boolean {
  const joined = text.toLowerCase().replace(/[-_.\s]+/g, "");
  return codes.some((code) => joined.includes(code));
}

/** An article code in a file name, such as "RING10187". Camera names like "IMG_1234" don't count. */
export function readArticleCode(url: string): string | null {
  try {
    const file = decodeURIComponent(new URL(url).pathname).split("/").pop() ?? "";
    const match = file.match(/(?:^|[^a-z\d])([a-z]{2,12}\d{4,8}[a-z]?)(?![a-z\d])/i);
    if (!match?.[1] || /^(?:img|dsc|image|photo|pic|screenshot|scaled|w|h)/i.test(match[1])) {
      return null;
    }
    return match[1].toLowerCase();
  } catch {
    return null;
  }
}
