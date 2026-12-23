# Community: build phases

A community app: chat like Discord, plus live streaming like Twitch, where people host live online.

Do one phase per Claude chat, in order. Each phase builds on the one before it.
To start one, open Claude Code in this folder and paste:

> Read PHASES.md and the existing code, then build Phase N only. Follow the shared rules. Run the tests and the build, try it in a browser, then tick the phase off in PHASES.md.

## Shared rules

- The frontend is React (Vite), in `src/`. `index.html` is only the shell Vite needs; do not build UI in it.
- The API is Express, in `server/`. The browser calls `/api/...` and never talks to Supabase directly, because the session lives in HttpOnly cookies.
- Data and accounts are in Supabase. Each schema change is a new file in `supabase/migrations/`. Never edit a migration that has already been applied.
- Permissions are enforced in the database with row level security, not only in the API or UI.
- Secrets go in `.env.local`, which git ignores. Never put a secret in `src/`.
- Do not run SQL on the real Supabase project, buy anything or create paid accounts without asking the owner.
- Reuse the existing styles, `Field.jsx`, `NameForm.jsx` and `api.js`.
- Commands: `npm run dev`, `npm test`, `npm run build`. Tests run migrations on an embedded Postgres (`server/fake-database.js`); load new migration files there too.

## Phase 1: Chat

- [x] Code: servers, invite links, text channels, live messages, message history
- [x] Owner: run `supabase/migrations/20261223000000_chat.sql` in the Supabase SQL editor (done 2026-12-23)
- [ ] Check on the real project with two accounts: create, invite, join, chat

Live messages use server-sent events held in the API process (`server/chat.js`), so run one always-on API instance. Serverless hosting or several instances would need a shared broadcast first.

## Phase 2: Go live

Goal: a member hosts a live video in a server, and other members watch it in the browser.

- [x] Add LiveKit (`livekit-client`, `@livekit/components-react`, `livekit-server-sdk`)
- [ ] The owner creates a LiveKit project; keys go in `.env.local` as `LIVEKIT_URL`, `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`
- [x] Migration: a `streams` table with server, host, title, start time and end time
- [x] Owner: run `supabase/migrations/20261224000000_streams.sql` in the Supabase SQL editor, after the chat one (done 2026-12-23)
- [x] "Go live" asks for a title, then shares the camera or screen with the microphone
- [x] The API issues short-lived LiveKit tokens: only the host can publish, and only server members can watch
- [x] Video with chat beside it, reusing `Conversation.jsx`
- [x] The stream ends when the host stops, closes the tab or loses connection. The API asks LiveKit whether the host is publishing, so no webhook is needed and this works on localhost
- [ ] Check on the real projects with two accounts

Done when: one account goes live, a second member sees and hears it, a non-member is refused, and closing the host's tab ends the stream.
Not in this phase: OBS streaming, recordings, public streams.

## Phase 3: Moderation

Goal: make it safe before strangers can join.

- [x] Roles: owner, moderator, member
- [x] Authors delete their own messages; moderators delete any message in their server
- [x] Kick and ban. A ban blocks rejoining, closes the person's open event streams and removes them from live video
- [x] Moderators can end a stream
- [x] Code: reset an invite link (owner); leave a server (everyone except the owner)
- [ ] Owner: run `supabase/migrations/20261225000000_leave_and_reset_invite.sql` in the Supabase SQL editor
- [x] Report a message or stream, with a list of reports for moderators
- [ ] Owner: then run `supabase/migrations/20261225100000_moderation.sql`. The Phase 3 code needs both files
- [ ] Check on the real project with two accounts

Done when: tests prove a banned member cannot read, send, watch or rejoin, and a member cannot use moderator actions.

## Phase 4: Discovery

Goal: people find live hosts outside their own servers. Needs Phase 3 first.

- [ ] A host can make a stream public; streams stay members-only by default
- [ ] "Live now" page with title, host and viewer count
- [ ] Host profile page, with follow and unfollow
- [ ] A notice inside the app when someone you follow goes live

Done when: a signed-in stranger can find and watch a public stream, and members-only streams never appear to them.
