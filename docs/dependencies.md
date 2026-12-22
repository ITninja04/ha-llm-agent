# Dependencies

Every package here is code that runs in someone's Home Assistant, so each has a row, an
exact version in `frontend/package.json` and a committed lockfile. CI refuses a change to
the list without the `new-dependency` label. "In the panel" is gzipped, measured
2026-12-21 from the production build's source map, and includes what a package pulls in.
None of the packages below has an install script.

## In the panel

| Package | Version | What for | Instead of | Maintainers | Licence | In the panel |
|---|---|---|---|---|---|---|
| react, react-dom | 19.3.1 | draws the panel | SolidJS, used until 0.12 | the React team (npm: fb, react-bot) | MIT | 68 kB |
| @assistant-ui/react | 0.15.40 | the chat: thread, tool calls, approvals, attachments, chat list. Its hosted service is not used | our own chat code | npm: yonom, okisdev, agentbase-bot | MIT | 125 kB |
| @base-ui/react | 1.9.0 | popups: placement, focus, closing. Chosen over Radix, whose popups lose styles or focus in a shadow root according to assistant-ui's guide | Radix, our own popover | the Base UI team | MIT | 36 kB |
| tailwind-merge | 3.7.3 | lets a component's classes be overridden, part of shadcn/ui | none that shadcn/ui supports | npm: dcas | MIT | 9 kB |
| class-variance-authority | 0.7.1 | button and badge variants, part of shadcn/ui | hand-written lookups | npm: joebell93 | Apache-2.0 | under 1 kB |
| clsx | 2.1.1 | joins class names, part of shadcn/ui | string templates | npm: lukeed | MIT | under 1 kB |
| marked | 18.1.1 | Markdown to HTML | none smaller with tables | npm: chjj, styfle, amidknight, tonybrix | MIT | 14 kB |
| dompurify | 3.5.1 | makes that HTML safe | leaving the HTML unchecked, which is not an option | Cure53 | MPL-2.0 or Apache-2.0 | 12 kB |
| tiny-markdown-editor | 0.2.35 | formats Markdown in the chat box as it is typed | larger editors | Jens-Fabian Goetzmann | MIT | 13 kB |

## Build only

| Package | Version | What for | Maintainers | Licence |
|---|---|---|---|---|
| tailwindcss, @tailwindcss/vite | 4.3.5 | the panel's CSS: only classes in use are shipped, 9 kB | npm: malfaitrobin, adamwathan, reinink | MIT |
| vite | 8.4.2 | the build | the Vite team | MIT |
| typescript | 7.0.2 | type checks | Microsoft | Apache-2.0 |
| @types/react, @types/react-dom | 19.3.4, 19.3.0 | types for React | DefinitelyTyped | MIT |

## Rules for an update

- Take a version that has been public for at least 7 days. A poisoned release is usually
  found and pulled within that time.
- Run `npm audit` and look at any new install script. In the tree today: `core-js`, which
  prints a notice and comes with `tiny-markdown-editor`, and `fsevents`, a macOS file
  watcher for Vite. Neither is needed, so `npm ci --ignore-scripts` works.
- `frontend/vite.config.ts` changes one rule in Tailwind's output (see the comment there).
  The build fails if an update moves it.
