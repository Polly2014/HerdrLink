# HerdrLink

HerdrLink is a mobile-first PWA for the **Herdr TUI**, not the separate Herdr App runtime. Its primary workflow is: an Agent needs input → a discreet notification → the correct conversation → an intentional reply → leave.

## Scope and status

- Start with one Host, an iPhone Home Screen web app and a private Microsoft Dev Tunnel. No FarPilot dependency, shared relay or SSH forwarding. Multi-Host aggregation is a later decision.
- Preserve the Quiet Intelligence design, Horizon H icon and time-of-day landscape. Prioritize the inbox and conversation over terminal controls.
- `0.5.0` is the published read-only viewer. Development builds are candidates; consult `package.json` and `README.md` for current commands. Do not replace a live installation while testing.

## Code map

- `cli.js`, `server.js`, `request.js`: CLI, loopback HTTP, static allowlist, request origin and pairing gates.
- `herdr.js`, `transcript.js`: scoped Session discovery, Pane identity and structured Claude, Copilot and Codex conversations.
- `control/`: device roles, trusted-device records, actions, event subscriptions, terminal transport and tunnel lifecycle.
- `web/`: PWA shell, inbox, conversation and controls. Edit `mobile.jsx` or `vendor/herdr-mobile/` rather than generated `web/mobile.js`. Retain the upstream MIT notice and document adaptations.

## Invariants

- Keep local reading the default. Require explicit Host opt-in for mobile access, control and terminal roles. Never downgrade failed tunnel authentication to public access.
- Bind every action to a current, verified target. Pane IDs can repeat across Sessions. Never guess a thread from the working directory, silently retarget a stale link or retry an uncertain write.
- Notifications are opt-in. Never include prompts, terminal output, workspace paths, device credentials or pairing material in notifications, URLs, logs or test fixtures. Opening a notification must not approve, send, or unlock anything.
- Keep existing pairing expiry, revocation and terminal relocking semantics. No production sessions, paid model calls, external publishing or deployment without explicit direction.
- Remembering requires both `--remember --tunnel NAME` and device consent. Trust expires after 30 days without sliding; session tokens stay ephemeral (8 hours maximum). Never persist a terminal grant or raw device bearer. Keep the trusted state and push keys outside the repository.
- Keep loopback Host/Origin rewrite handling scoped to a live named tunnel. Require corroborating same-origin browser metadata and the current HTTPS Referer for rewritten origins. Never infer a trusted origin from localhost alone or apply the rewrite to WebSocket origins.
- Keep HTTP pairing, Agent actions, push and recovery independent of the optional WebSocket and PTY packages. Refuse an explicit `--terminal` before listening if either is unavailable. Test both full and core installs as described in `README.md`.

## Development

Use Node.js 20+, npm and Herdr TUI 0.9.5 as the current baseline. Run from this directory:

```sh
npm ci --ignore-scripts
npm run build
npm test
python3 test/reader.py
python3 test/paired.py
python3 test/paired.py webkit
python3 test/remember.py
```

Start with targeted `node --test` cases. Browser checks need Playwright and the matching engines; paired tests also use a temporary HOME, Herdr and a compiled echo fixture on macOS. Keep tests isolated. Verify package contents with `npm pack --dry-run --ignore-scripts` after building.

Browser emulation does not establish real iPhone lock-screen delivery, Safari login persistence, Windows behavior or model responses. Record those checks separately.
