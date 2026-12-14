# OrbitBot

OrbitBot is a free-to-use text editor with selection-based rich-text formatting, autosave, local draft recovery, search, and document export.

See the [workspace guide](docs/workspace-design.md) for search, projects and folders, templates, document tabs, My tasks, quick capture, links, split view and Workspace AI.

The workspace includes a home page with recently edited notes and favorites, sorting, expandable document trees, and Trash with restore and permanent deletion. Changes show whether they are saved on the server or only in this browser. Pending edits sync automatically when the browser reconnects; use **Retry sync** to retry manually. Archive keeps inactive notes accessible, version history previews and restores saved checkpoints, and document details let you set icons and covers. Writing preferences sync with registered accounts.

## PostgreSQL / Neon

Copy `.env.example` to `.env` and set the JDBC URL, database username, and password. The app reads this ignored local file on startup; deployment environment variables take precedence. Docker Compose requires this file and passes it into the container. Never commit the real file.

For Neon, retain `sslmode=require&channelBinding=require&currentSchema=orbitbot` in the JDBC URL and set `DATABASE_SCHEMA=orbitbot` as shown in the example. Flyway creates the schema and applies versioned migrations; Hibernate validates the resulting schema. An existing pre-Flyway database requires a backup and a one-time baseline at version `0`; follow the [production upgrade instructions](docs/production.md) before starting the upgraded app. Hibernate explicitly qualifies table names with that schema, which also works through Neon's connection pooler. Other application tables are left untouched. PostgreSQL stores document bodies as `text`, including long rich-text notes.

Neon is the primary store for authentication and user data, including document text. Normal startup requires a PostgreSQL JDBC URL, username, and password; missing settings or an H2 URL stop startup. H2 remains available for isolated automated tests under the explicit `h2-test` profile. Production rejects H2 even when that test profile is active. Existing local H2 files are retained and are not automatically imported into Neon.

Login retrieves the account by email from `orbitbot.app_users` and verifies its BCrypt password hash on the server. Signup, profile changes and password changes write back to Neon. Plaintext passwords and database credentials are never saved in browser storage.

| User data | Neon tables |
| --- | --- |
| Account profile, email, password hash and account status | `app_users` |
| Workspace names, ownership and descriptions | `workspaces` |
| Document HTML/JSON, hierarchy, favorites, archive, Trash, icons and cover references | `documents` |
| Saved revisions and restore checkpoints | `document_versions` |
| Registered users' theme, writing and sidebar preferences | `user_preferences` |
| Account and guest sessions | `spring_session`, `spring_session_attributes` |

Browser document drafts and preference caches support recovery and pending synchronization. Neon holds the persistent server records; guest display preferences remain browser-scoped.

## Production

The deployment target is `https://www.orbitbot.in` on Render. See the [production release and database upgrade guide](docs/production.md). Keep the production profile on the HTTPS host; use the default profile on HTTP localhost.

The Render and Compose service definitions use the existing `orbitbot` service name. Existing notes, sessions, and local recovery copies still use their original storage identifiers.

## Deploy with Docker Compose

Install Docker Engine with the Compose plugin, then build and start the service:

```sh
docker compose up --build -d
```

The app binds to `127.0.0.1:8080`, not to the public network interface. For an internet-facing deployment, put it behind a TLS reverse proxy and forward HTTPS traffic to `http://127.0.0.1:8080`. Do not expose the app directly over unencrypted public HTTP.

Check health and logs with:

```sh
docker compose ps
docker compose logs -f orbitbot
```

Set `APP_PORT` if port `8080` is already in use. Stop the service with `docker compose down`.

## Data and privacy

OrbitBot opens in a private guest workspace; signing up is optional. Guest documents are scoped to the browser's server session. Creating an account or logging in transfers that session's documents to the account. Registered users can only list, read, update, delete, export, and share their own documents. Sessions use HTTP-only, same-site cookies and CSRF protection. Set `SESSION_COOKIE_SECURE=true` when serving OrbitBot over HTTPS.

Documents are stored in Neon and survive container recreation. Storage and backups are managed by Neon. Docker Compose does not create a separate local database or data volume. Local H2 files or volumes from older releases remain available for an explicit, reviewed migration; changing the connection does not copy their contents.

While editing, the browser also keeps a local copy of each document. Copies are scoped to the current guest session or account, refreshed as you type, and expire 30 days after the most recent edit. Unsynced edits or newer local copies are restored and synchronized when the app loads. Clearing browser site data removes these copies; the server database remains the primary persistent store. Account switching requires pending edits to sync first.

Moving a document to Trash preserves its content and favorites. Its children move to the workspace root. Restoring brings it back under its original parent if that parent is still available; promoted children stay at the root. Documents remain in Trash until their owner explicitly deletes them permanently. Trash is private to each guest or account and moves with guest notes when signing in.

Documents that existed before ownership was introduced are retained in the database with no owner and are deliberately excluded from every guest and account API. They are not assigned to the first user or guest. An operator must explicitly review and assign legacy rows before making them available. Local drafts created by older releases are likewise not auto-imported because they have no trustworthy owner identity.

Accounts are stored in the configured database. Guest access depends on the browser's server session; losing that session can remove access to guest notes. Create an account or log in to move guest notes into an account and access them from other browsers. Use HTTPS for network access. Sessions are stored in the configured database and survive application restarts. PostgreSQL instances can share these sessions. Do not run multiple replicas against the same H2 volume.

## Run locally without Docker

```sh
./gradlew bootRun
```

The app reads Neon settings from the ignored `.env` or deployment environment. Keep the `production` profile for the HTTPS host and use the default profile for HTTP localhost. Database settings are required in both cases.

In VS Code, select **OrbitBot (Gradle runtime)** in Run and Debug, then press **F5**. Its pre-launch task builds the application classes and copies Gradle's resolved runtime dependencies to `build/vscode-runtime`. This includes the PostgreSQL driver, Flyway database support, and JDBC sessions even if VS Code's imported Gradle model is stale. Stop any existing OrbitBot process on port 8080 before starting another instance.

## AI assistant usage

Set `DEEPSEEK_API_KEY` to enable the assistant. The default model is `deepseek-flash`. Flyway V4 creates the shared quota counters and request metadata tables in the configured schema.

| Limit | Guest session | Registered account |
| --- | ---: | ---: |
| Daily requests | 5 | 30 |
| Daily tokens | 20,000 | 100,000 |
| Requests per rolling minute | 2 | 5 |
| Concurrent requests | 1 | 1 |

Guests also share a separate limit per hashed IP address, with the same defaults as a guest session. Behind a reverse proxy, configure trusted forwarding so the servlet receives the client IP. Daily counters reset at 00:00 UTC. The assistant reserves tokens against every applicable limit before calling DeepSeek, including a maximum of 2,048 output tokens and an input estimate capped at 16,000. Usage logs record accounting metadata and omit prompts and document contents.

The default application budget is USD 1.00 per UTC day. Change it with `AI_QUOTA_DAILY_BUDGET_USD`. Cost estimates use conservative peak, uncached pricing. Set `AI_QUOTA_INPUT_USD_PER_MILLION` and `AI_QUOTA_OUTPUT_USD_PER_MILLION` to match the upper rates for your configured model. The quota environment settings and their defaults are listed in [application.properties](src/main/resources/application.properties). [DeepSeek model pricing](https://api-docs.deepseek.com/quick_start/pricing/)

`GET /api/ai/usage` returns the caller's remaining requests and tokens. `POST /api/documents/{id}/ai` includes updated usage on success. Clients can send a UUID in the `Idempotency-Key` header to prevent duplicate provider calls. Submitting the same key again returns HTTP 409. An ambiguous provider failure retains its full reservation against the original UTC day, and the reconciliation job releases stale concurrency slots after their five-minute lease expires.

The editor sends a bounded Tiptap document snapshot with stable block IDs, the selection or cursor, the saved revision, and writing preferences. The assistant streams its answer and presents proposed operations for review when generation finishes. Accepting an operation batch applies it as one undoable edit. The AI endpoint also supports a regular JSON response for clients that omit `X-OrbitBot-Stream: true`.

Choose **Whole note**, **Selection**, or **Current section** in the composer. Selection requests start with the selected excerpt. **Include recent chat** independently adds recent messages from the active chat. The assistant prioritizes relevant passages within the input budget, shows which sections it consulted when context is partial, and links cited excerpts to their location in the note.

Use **Rewrite selection** to review a replacement for the selected passage. **Continue writing** adds new text at the cursor or just after a selection. **Answer or reply** returns a chat response you can copy or insert below the selection.

When you keep typing during a request, answers based on the earlier version stay available. Edit proposals track their original targets. If a target changes, use **Regenerate for current text** to ask for a fresh proposal. Replies can be copied or inserted below the selection as an undoable edit when the answer still matches the current version. **Stop** closes the browser request, and **Retry** resubmits the same prompt. A provider request that already started can still count toward usage.

Use **Meeting notes to actions** to prepare a proposed Decisions section and a checklist of agreed actions. **New chat** starts a separate conversation in the same note. Enable **Save chats on this device** to resume conversations after refreshing this browser. Turn it off to remove the saved copies for the note.

### Writing modes and context

Open the writing partner with **Alt+A**. **Auto** infers the action. **Ask** answers in chat. **Edit** proposes changes for approval. **Review** checks grammar, clarity, repetition, inconsistencies and missing details. Press Enter with an empty Review prompt to run the standard checks, or type a narrower request. Plain-text revisions highlight changed words. Select **Show passage** to locate a finding or **Pin comment** to keep it on this device. Resolve a pin to remove it. Pins store the quoted passage and comment outside the document and are excluded from exports.

Type **@** in a prompt and select up to three other saved notes in the active workspace. The server checks ownership and sends read-only excerpts of up to 1,200 UTF-8 bytes per note. Remove a reference with its × button. Attachments apply to that request and its retries. **Shorter**, **Expand** and **Simplify** use the answer as the excerpt. **Try again** repeats the original request while the document is unchanged.

Open **AI settings** to save style guidance and an optional writing sample locally for this workspace. These are sent with manual AI requests until you clear and save the settings. **Dictate** uses the browser’s speech recognition service, which may process audio remotely. Review the transcript before sending. Browser support and microphone access are required.

**Suggest text as I type** is off by default. When enabled, pause at the end of a paragraph with the panel closed. Autocomplete sends up to 800 characters of that paragraph. Press Tab to accept or Escape to dismiss. Suggestions count toward normal AI usage and are capped at one fifth of the daily request limit, rounded down with a minimum of one. The defaults allow one attempt for guests and six for registered users each UTC day. The usage API reports the remaining count in `remainingCompletions`.

## Checks and editor bundle

Run backend checks and build the release with `./gradlew test bootJar`. Run restart and persistence checks with `npm run test:persistence` afterward.

The browser loads the editor from the included `static/vendor/editor.js` bundle. No external JavaScript CDN is needed to start or edit notes. After changing editor dependencies or `src/editor/index.js`, run `npm ci` and `npm run build:editor`, and include the updated bundle and license notices with the source changes.

Run browser checks with `npm ci`, `npx playwright install chromium`, then `npm run test:ui`. These start an isolated H2 test server on port 8081. Set `ORBITBOT_TEST_URL` to use an existing test server and `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to use an installed Chromium browser. Avoid pointing these checks at a live workspace.

## Developer documentation

- [System architecture diagrams](docs/architecture.md) — browser, backend, database, export, and sharing flows; rendered on GitHub and in the VS Code Markdown preview.
- [Persistence implementation](docs/persistence.md) — workspaces, preferences, concurrency, history, migrations and sessions.
- [Backend class diagram](docs/class-diagram.md) — classes and their relationships.
