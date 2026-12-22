// The pages a reply was based on, as links under it. Adapted from assistant-ui's Sources
// (MIT, see NOTICE), which draws one link per source part and fetches no favicon.
//
// Titles are the pages' own words, so nothing here trusts them: they are drawn as text, in
// a <bdi> so a right-to-left mark cannot turn the rest around, and the site's name always
// stands beside them, because a page can call itself anything.
import type { SourceMessagePartComponent } from "@assistant-ui/react";

/** The address to open, or undefined for anything that is not a plain web page. */
export function webAddress(url: string): URL | undefined {
  try {
    const u = new URL(url);
    return (u.protocol === "https:" || u.protocol === "http:") && !u.username && !u.password ? u : undefined;
  } catch {
    return undefined;
  }
}

export const Source: SourceMessagePartComponent = (part) => {
  const url = part.sourceType === "url" ? webAddress(part.url) : undefined;
  if (!url) return null;
  const title = part.title?.trim();
  return (
    <a
      data-slot="source"
      href={url.href}
      target="_blank"
      rel="noopener noreferrer"
      title={title ? `${title}\n${url.href}` : url.href}
      className="source inline-flex h-7 max-w-full min-w-0 items-center gap-1.5 rounded-full border border-border bg-card pr-3 pl-1.5 text-[12.5px] text-foreground no-underline outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-primary"
    >
      <span
        aria-hidden
        className="flex size-[18px] flex-none items-center justify-center rounded-full bg-muted text-[10px] font-semibold text-muted-foreground"
      >
        {url.hostname.replace(/^www\./, "").charAt(0).toUpperCase()}
      </span>
      {title && <bdi className="max-w-[220px] min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{title}</bdi>}
      <bdi className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground">{url.host}</bdi>
    </a>
  );
};
