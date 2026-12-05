# Design rules

Read this before generating or restyling any screen. These are defaults to avoid unless the brief explicitly asks for one. A pattern is not wrong by itself; it is slop when it shows up by reflex, regardless of the product.

Precedence: **the brief > this file > generic defaults.** If a rule does not fit the product, document the exception here before using it.

## Core house rules

### Never

- No gradients or glow in UI chrome.
- No icons in rounded, tinted boxes as decoration.
- No all-caps or eyebrow labels.
- No nested cards or decorative pills.
- No bold. Regular (400) and medium (500) only.
- No raw hex, rgb, or Tailwind palette classes in components.
- No shadow on anything that does not float.
- No motion over 300ms, bounce, or elastic easing.

### Always

- Sentence case for UI, headings, buttons, navigation.
- Semantic tokens only in components.
- Shadows only on menus, dialogs, popovers, toasts.
- Motion under 300ms; animate transform/opacity.
- Check 390px width, dark mode, and keyboard focus before done.
- One filled primary button per view.
- Labels always carry meaning; icons never alone.

## Color and effects

- Pick one accent from the product. Use it for the primary action, links, and focus. No purple-to-blue or violet-to-pink gradients on backgrounds, buttons, or text.
- No cyan, neon, or acid-green glow on near-black as the default dark mode. Keep a dark theme if it fits, but drop the halo.
- Do not default to warm cream/beige canvas with terracotta/clay accent. The surface must come from this product.
- Do not use tinted near-black (#0B0B0B, #111) as a stand-in for black, or stock Tailwind gray ramps as the palette.
- Use semantic tokens: `bg-surface`, `text-primary`, `text-secondary`, `border-subtle`, `color-action-primary`. Components may not use primitives or hex.
- Limit the gray ramp: two text neutrals and one border/divider token.
- No gradient text. Use size or weight for emphasis, in a solid color.
- No blurred color blobs, radial halos, or spotlights behind heroes/sections.
- No glassmorphism or frosted blur as decoration. Solid surfaces. A real overlay may use translucency only if text contrast stays legal.
- No glow, neon shadows, or glowing borders. Cards get a 1px border or nothing. One soft shadow, floating layers only.
- Never combine a hairline border and a wide soft shadow on the same card. Choose the edge or the shadow.
- No thick colored stripe on one edge of a rounded card (“side-tab”). Mark selection with a wash or a 1px border all around.
- No thick accent border on a rounded card.
- No repeating-gradient stripes, decorative CSS grids, or graph-paper backgrounds unless the product is a canvas, map, or measuring tool.
- No gray text on a colored/tinted background. Tint the text toward the surface or use a light color; check contrast on the actual background.
- Do not default to absolute black on absolute white (or reverse) without checking the palette.
- Status may not be color-only. Pair a dot with text (or use text alone). It must survive grayscale and forced colors.

## Typography

- Do not default to Inter, Roboto, Arial, Geist, Plus Jakarta Sans, Space Grotesk, DM Sans, Satoshi, or system UI as a safe face. Choose type for this product.
- At most two families: one text face, optionally one clearly different display face. No third mono unless the product is about code.
- Type scale: 6–8 sizes maximum, steps about 1.25× or more. No new size per block.
- Regular and medium only. No bold, black, or extra-bold. Emphasis comes from size, not weight past medium.
- Sentence case. No all-caps, tracked small caps, or wide letter-spacing on labels/body. Capitals only for very short, rare labels if the brief demands.
- No uppercase/tiny eyebrow or kicker above every heading. If the heading names the section, delete the label.
- Do not accent a single word in a headline with italics, a second color, underline, or gradient.
- No oversized hero H1 that fills the first screen. Shorten or reduce so the offer and next action fit.
- Keep body near 16px+, line-height near 1.5, measure 65–80 characters. No justified copy.
- Use `text-wrap: balance` on multi-line headings; `text-wrap: pretty` on body.
- No mono for ordinary metadata, badges, or “technical vibe” labels. Mono is for code and tabular data.
- Do not make interface text tiny. If it cannot be read at 390px without pinch-zoom, enlarge it.

## Layout and cards

- No template hero: centered pill, oversized headline, subtitle, two buttons, blurred blob. Lead with the product: a real screenshot, a working demo, or a headline beside it.
- No “hero metric” layout unless one number truly explains the product; then give it context.
- Do not build every section as a three-column grid of identical feature cards. Vary: screenshot, list, before/after, one detailed block.
- No nested cards inside cards inside bordered rows. One container level. Separate inner items with space or a hairline.
- Do not give every block the same radius, shadow, and padding. Hierarchy comes from type and space, not boxing.
- At most two or three radii tied to role (e.g., 4px controls, 8px cards, 12px dialogs). No new radius per component.
- No decorative pills/chips/fully rounded tags as section chrome. Pill = toggle. Full radius is for avatars, switches, radio marks.
- No pill/badge above the main headline (“New”, “AI-powered”, “Introducing”).
- No row of equal stat cards shouting every number at the same volume.
- No decorative 01/02/03 unless the content is a sequence.
- Do not center every section by default. Choose alignment on purpose; left is easier to scan.
- Do not use equal spacing everywhere. Related items close, groups apart. Use a 4px scale: 4, 8, 12, 16, 24, 32, 48, 64, 96.
- Heading gets more space above than below.
- No card/text flush against the viewport or scroller edge. Consistent padding, especially at 390px.
- Do not hide complex settings in a cramped modal. If the task needs room, use a page or panel.
- Do not copy the same hero/logos/metrics/three-cards/testimonials/FAQ stack on every page.

## Dividers

A divider is structural, not decoration. Use one only where two different regions meet:

- window chrome and content
- a panel and the workspace
- the document paper edge
- the header of a floating dialog

Never between list rows, form options, footer/status cells, toolbar groups or repeated cards.
Use spacing, hover and a selected wash instead. If a heading already names the section, the
line above it is redundant. When in doubt, remove it.

## Icons and imagery

- No icon in a rounded, tinted square/circle above a heading. Place the icon beside the title or omit it.
- No emoji as icons. One line-icon set, one size/stroke family.
- Icons may not be louder than the feature. If the icon adds no meaning a screen reader gets, remove it.
- Show the real product. No marketing page without a screenshot, UI, or artifact.
- Do not mix illustration styles. One image kind per site.
- No generic geometric/3D-blob/SVG-mascot decoration.
- No stock smiling teams, handshakes, or laptops. Real product shots, diagrams, or nothing.
- No heavy dark/colored overlays that hide the image.
- No broken/placeholder images. Hide the slot until the real asset exists.
- No novelty torn edges/crops without a prepared asset.

## Copy and content

- No interchangeable slogans (“Build faster”, “Unlock potential”, “All-in-one platform”).
- Ban filler/hype unless literally true: unlock, supercharge, seamlessly, robust, cutting-edge, next-generation, world-class, revolutionary, elevate, empower, streamline, unleash, game-changing, reimagine, magic, delightful.
- No aphoristic slogan pairs (“Not a feature. A platform.”). Use a normal sentence.
- Do not overuse em dashes or middle dots in meta strings (`Fast · Secure · Simple`). Put each fact in its own element with a gap.
- No decorative arrow on every link/button. Text names the destination.
- Button labels state the outcome: “Start a free trial”, “Save changes”, “See pricing”. Not “Get started”/“Submit” everywhere.
- Write from the user’s point of view, active voice, one job per sentence.
- Errors: what happened + how to fix. No apology, joke, or vagueness.
- Empty states invite a next action; never “No data.”
- No fake metrics, logos, testimonials, rounded brags. Real content or clearly marked sample data.
- No repeated label in title, badge, and body. Say it once.
- If the headline could sit unchanged on a competitor’s site, rewrite it.

## Motion

- Under 300ms. No bounce, overshoot, springy elastic, playful settle.
- Animate only what the user caused (open, close, expand, confirm, reorder).
- No scroll-driven reveals that hide content until in view.
- No looping decorative motion: pulsing dots, ping badges, shimmering text, wiggling icons, marquees.
- No shimmer/pulse on text that must stay readable. One spinner is enough.
- Honor `prefers-reduced-motion`; content visible even if entrance animation never runs.
- Animate transform/opacity, not `all`, width, height, or layout properties.

## Components and spacing

- One filled button per view. Second action is outline or text.
- No fake terminal windows, typed-cursor heroes, or hacker chrome.
- No side-rail accent bars, floating gradient orbs, sparkle badges.
- Do not invent a component when text/list/table is enough. Not everything is a card.
- Shared padding scale. Text never touches a button/input/card edge.
- No five shadow styles. No shadow on resting surfaces; one token for floating layers.
- Lists/tables/forms align to a consistent grid or max width.
- Tabular numbers for comparable figures. No gradient/sparkline/animated counters unless the brief needs a live value.
- Do not clip dropdowns/tooltips/popovers in `overflow:hidden`. No horizontal scroll.
- Bento grids are not a default. Use only when content benefits from uneven tiles.

## Accessibility, responsive, QA

- Check 390px and one desktop width. Nothing important overflows/overlaps/needs sideways scroll.
- Dark mode is first-class, not an invert filter. Tokens map to both themes.
- Every interactive element has a visible, tokenized keyboard focus state.
- WCAG AA: 4.5:1 body, 3:1 large text/UI boundaries. Recheck labels, placeholders, text on tints/images.
- No skipped heading levels: one h1, then h2/h3.
- State not conveyed by color alone. No color-only dots, no red/green without words, no colored bar as the only selected cue.
- Links/buttons have unique, descriptive names. No page of identical “Learn more”.
- Respect reduced motion, visible focus, target size ~24–44px with spacing.
- Never hide content at rest hoping JS reveals it. Usable if animation/fonts/scripts fail.
- No uncaught script errors, broken images, or text covered by sticky chrome.

## Process and tokens

- Identify product, audience, primary job before choosing a look. Visual decisions come from the subject, not a “modern SaaS” kit.
- Write a short design plan first: 4–6 named color tokens, type roles, layout idea, a few principles. If it would fit any product, revise.
- Spend the bold choice in one place. Keep the rest quiet. Remove one decorative element before shipping.
- Two token layers: primitives (raw values) and semantic roles (`text-secondary`, `bg-surface`, `border-default`, `shadow-float`). Components use semantic only.
- Document fonts, sizes, radii, shadows. One-off values are usually mistakes.
- Real content beats lorem/fake avatars.
- Lint/review against these rules before calling a screen done. Do not trade one cliché for the next.
- When the brief explicitly asks for a look on this list, follow the brief. These constrain defaults, not a stated brand direction.

## Project decisions (EditFiles)

These are deliberate choices for this product, recorded so they are not mistaken for defaults.

- **Audience:** office workers on Windows/Edge, low confidence, mouse and keyboard first. Familiarity beats novelty.
- **Typeface:** Source Sans 3 for UI, Source Serif 4 for document content. Both bundled locally, two families, 400/500 weights only.
- **File marks:** a bare glyph in the family colour plus the extension in text. No tinted tile, no rounded box, no shadow. The family colours are semantic data colours, used on the glyph only.
- **Document preview:** serif content is content, not UI. Paper stays light in both themes; the surrounding workspace follows the theme.
- **PWA:** full-bleed app, no fake OS window chrome. Install/offline state is part of the product, not a marketing badge.
- **Window chrome:** the Tauri shell is real, not drawn decoration. macOS keeps native traffic lights and the system menu bar; Windows/Linux get working custom caption buttons. No drawn macOS lights on Windows and no drawn Windows buttons on macOS.
- **Documents are windows:** each open file gets its own top-level window with its own shell, history and undo. The Start window is the home window. Opening the same file focuses the existing window.
- **Fixed section rail:** every window starts after the window controls with the same section tabs. The document name follows the tabs as a muted title. No app wordmark or file chip sits before the tabs, so the tabs never move between Start and a document.
- **One accent:** blue, taken from the file/office context. File-family colours are data, not a second accent palette.

## Current status

The strict pass is applied to both the app and the file-types sheet. The PDF screen now demonstrates the persistent document model: open once, compress, sign, export, with a visible history strip and working Undo/Redo. The file stays in place; export writes a copy. The six workspace archetypes are documented in `mockups/workspaces.html`: Page, Canvas, Table, Text, Timeline, Archive/Inspector.

Still open:

- Real engines behind the tools; compression, signing, and export are simulated.
- The Search tools button is a stub; it needs a command palette.
- The capability matrix: detect, convert, edit per format. The sheet lists identity, not capability.
- OPFS persistence for the working file and history; a reload currently resets the prototype.
- The Canvas, Table, Text, Timeline and Archive workspaces are laid out in the archetype sheet, not implemented in the app yet.
- User testing at 390px and in both themes with real office workers.
- Actual support verification for all 57 formats.

## Sources

Compiled from the provided rules plus public anti-slop catalogs:

- Impeccable by Paul Bakaus — https://impeccable.style/slop/ — https://github.com/pbakaus/impeccable
- Anthropic frontend-design skill — https://github.com/anthropics/skills/blob/main/skills/frontend-design/SKILL.md
- Vercel Web Interface Guidelines — https://vercel.com/design/guidelines
- design.how AI slop UI rules — https://design.how/ai-slop-ui
- Sam Vllaco, AI Slop UI examples — https://samvllaco.com/writing/ai-slop-ui-examples/
- Sitepeel AI Slop Website Report 2026 — https://sitepeel.dev/reports/ai-slop-websites-2026/
- illos AI slop checklist — https://illos.dev/guides/ai-slop-website-checklist
