# Station by DevCrashFlash

Station is a local-first desktop workspace for turning scattered developer work into focused, actionable projects. Capture ideas and links, route work to the right project, review pull requests, launch AI-assisted commands, and reconstruct your day without waiting for remote services to load.

Station opens in **Tasks**, where open tasks and Jira and Trello assignments appear together. **Inbox** holds captures that still need triage and shows today’s meetings in the sidebar. **Work** shows your open GitHub pull requests and GitLab merge requests. **Reviews** shows requests that ask for your review. Open a project from the rail to create or manage its tasks.

## One shortcut, wherever you are

Press `Cmd/Ctrl+Shift+Space` to open Station's global overlay without leaving your current app. Capture something for the Inbox, jump back into an active AI agent, or launch an installed program entirely from the keyboard.

![Station global overlay with Inbox, AI Agents, and Programs tabs](docs/assets/station-global-overlay.png)

### Resume AI agents without context switching

The same overlay surfaces recent Codex and Claude sessions, prioritizes agents waiting for input, and lets you reopen the right desktop or terminal session with the keyboard.

![Station global overlay showing fictional Codex and Claude sessions with one agent waiting for input](docs/assets/station-global-agents.png)

## What Station brings together

- **Capture work from anywhere.** Open the global overlay from any app to save a thought, file, Trello card, GitHub pull request, or GitLab merge request to the Inbox.
- **Keep project context close.** Group tasks with repositories, boards, local checkouts, related work, and external conversation history.
- **Run tools beside your work.** Keep persistent built-in terminal tabs, split panes, searchable output, and detected file links inside the workspace.
- **Review and delegate.** Open pull-request reviews inside Station or hand a task to reusable Codex and Claude prompts.
- **See the shape of your day.** Combine calendar events with GitHub, GitLab, Trello, and Jira activity in a searchable timeline and Markdown summary.
- **Stay productive offline.** Projects, tasks, resources, and most organization workflows load from the local database first.

## Optional workspace features

Settings includes separate **Terminal**, **AI Sessions**, **Review**, and **Activity** controls. Disable Terminal to hide its tab bar and shortcuts while preserving saved layouts and any running processes. Disable AI Sessions to hide AI Agents from navigation and Quick Capture and pause background monitoring. Review can be disabled independently, and Activity can be hidden from navigation without deleting its history.

AI Agents and AI Commands appear when Station detects a supported Codex or Claude CLI or desktop installation. AI Commands remain available independently of the AI Sessions toggle; CLI commands require Terminal to be enabled.

## A complete developer workspace

### Built-in terminals

Keep persistent terminal tabs beside the main workspace, split them into multiple panes, move between panes from the keyboard, search output, and open detected file paths without leaving Station.

Drag local files or folders onto a terminal pane to insert their full paths at the current input cursor. Multiple paths are separated by spaces, and dropping never presses Enter. Images are inserted as paths; clipboard paste keeps its existing behavior. Paths are quoted for the shell Station launched; nested shells and SSH sessions may use different quoting rules. In Windows `cmd.exe`, paths containing `%` or `!` are rejected because they can expand as variables even inside quotes.

![Station's built-in terminal workspace with persistent tabs and two split terminal panes](docs/assets/station-terminal.png)

Terminal applications can copy UTF-8 text to your local clipboard using OSC 52, including over SSH. Clipboard writes are enabled by default, independently of copy-on-selection; clipboard reads are not supported. Remote Vim or Neovim must be configured to send OSC 52 when yanking, and tmux must allow the sequence through. Mouse behavior is unchanged. Requests support the default, `c`, `p`, and `s` targets (all use the system clipboard), with a maximum of 1 MiB of decoded text.

On macOS, new terminal sessions use a UTF-8 locale so CLI apps copying through `pbcopy` preserve table borders, accents, and emoji. Existing UTF-8 locales are preserved. Restart the terminal session after updating to apply this default; shell startup files can override it.

To test from a shell inside Station: `printf '\033]52;c;%s\007' "$(printf 'Hello from Station' | base64 | tr -d '\n')"`, then paste into another application.

### Project Quickstart

Start your project services with one shortcut. In a terminal tab with a single pane, Quickstart detects matching files in the current directory and shows the commands beneath the input line. Click **Quickstart** or press **Cmd+S** (**Ctrl+S** outside macOS) to start all matching commands in their own panes while keeping focus on your shell.

Configure conditions, commands, rule order, and pane positions under **Settings → Terminal → Quickstart**. Docker Compose and Symfony rules are included by default. Dismiss the bar with **×** or **Esc**; it reappears when you change directories and rules match again. Commands only run when you activate Quickstart and are never replayed when restoring tabs.

Path conditions are relative by default: `public/index.php` checks for a file beneath the current directory. Absolute directory conditions must end in `/` and match the current directory itself:

| Condition | Matches |
| --- | --- |
| `/Users/alex/Projects/storefront/` | Exactly the `storefront` directory |
| `/Users/alex/Projects/*/` | Immediate child directories only |
| `/Users/alex/Projects/**/` | Descendant directories at any depth |

Both wildcard examples exclude `/Users/alex/Projects/` itself. Use **All conditions match** to combine a directory condition with a relative file check, or **Any condition matches** for alternatives. Absolute file checks are rejected; relative checks keep their existing literal-path behavior.

![Quickstart beneath the terminal prompt, offering Docker Compose and Symfony with a single Cmd+S button and X/Esc dismissal](docs/assets/station-quickstart.png)

### File Search

![Station File Search with project navigation, directory groups, multiple selected files, and type and date filters](docs/assets/station-file-search.png)

Choose **File Search** in the navigation rail to browse your Mac's directories above a searchable file list. It starts in your Documents folder; change this under **Settings → File Search → Starting directory**. Drag directories from Finder or the directory navigator onto the favorites bar beside **Home** and **Mac** to save shortcuts. Click **Drop folders here** or the folder-plus button to choose one without dragging. Manage, reorder, and remove shortcuts under **Settings → File Search → Favorite directories**. These are Station shortcuts and do not read Finder’s favorites list. Click the empty area to the right of the breadcrumb to edit the full path; press Enter to navigate or Escape to cancel. Breadcrumb segments and Up also navigate directories. Use `*` as a filename wildcard, for example `*.png` or `logo*.png`; other special characters stay literal. Plain text matches anywhere in a filename. Searching includes subdirectories by default; clear **Include subdirectories** to search only the selected directory. An empty filename or a lone `*` shows files directly in that directory without starting a filename search; date and type filters still work independently.

File type buttons provide readable categories and icons, including images, PDF documents, text, source code, spreadsheets, audio, video, and archives. Open **More types** and star the types you want to keep in the quick filters; favorites are remembered. The active type remains visible even if it is not a favorite. Select multiple type buttons to include files matching any selected type; **All file types** clears the selection. Type filters work without a filename. Hidden files and directories are hidden by default; **Show hidden** includes dotfiles and files marked hidden by Finder. Files and folders use the icons supplied by macOS, including associated application and custom file icons. Native icons are prepared before entries appear, so directories never flash a replacement icon. Type icons are reused for 24 hours; icons stay within a 32px square (12px for the directory grid). Image previews replace the native file icon when ready, remain within the same 32px slot, and have no app cache. If a preview is unavailable, the native icon stays visible. Results show both creation and modification dates. **Sort by → Auto** is the default: it groups the displayed results by directory, with less nested directories first. Sticky directory dividers identify every group, including the current directory. Click a divider to expand or collapse its files while keeping that directory in view; the folder button opens it. You can also sort by name, creation date, or modification date in either direction. Date searches default to **Date created**. Thumbnails are generated in temporary storage; originals are unchanged.

**Adobe Suite Documents** is starred by default and combines native Adobe project formats plus PostScript/EPS (PDF is a separate filter). Separate filters cover Photoshop, Illustrator, InDesign, After Effects, Premiere Pro, Audition, Lightroom, Adobe XD, Animate, and InCopy. File type filters use a shared catalog of filename extensions; **Images** includes JPEG, PNG, SVG, Photoshop, and the other supported image formats. Existing saved favorites remain unchanged.

The compact directory grid and results share one scroll area. Breadcrumbs sit above the directory grid with **Up** and a left arrow beside them. The editable breadcrumb and directory toggle stay sticky above the search controls while the directory grid scrolls away. Type and date filters sit in a right-hand panel beside the file list, with exclusions collapsed at the bottom. On narrow windows, the filters stack above the results. Use the date timeline to drag a range, enter exact dates, or apply a quick range. Switch between **Date modified** and **Date created**; dates include the entire selected days in your local timezone. Date filters also work without a filename. **All time** clears the date range.

Expand **Search exclusions** to save directory names or full paths, one per line. `vendor` and `node_modules` are excluded by default. Names match directories anywhere; full paths exclude the specified directory and its descendants. Exclusions affect searches while directory navigation remains available. Results can be opened, revealed in Finder, or copied as full paths. Right-click for **Copy** (paste the items into Finder), **Copy full path**, **Rename** for a single file, **Reveal in Finder**, or **Move to Trash**. Shift-click or Shift+arrow keys select a range; Command-click toggles individual files, and Command+A selects all visible results. Copy and drag include the entire selection. The right-click menu shows the selected item count and available group actions. Rename and Trash update the list immediately without restarting the search. Keyboard users can open the same menu with Shift+F10.

Press **Space** to preview selected files with **macOS Quick Look**, including images, documents, and videos, without opening another app. Arrow keys browse the previews and **Escape** closes the panel. Change the Quick Look shortcut under **Settings → File Search → Quick Look shortcut**. Down from the search field focuses the first visible file; Up from that file returns to search. **Enter** or **F2** renames a single file on macOS, with Enter to save and Escape to cancel. Double-click or **Command+O** opens it.

File Search reads the filesystem directly and does not depend on Spotlight. Matches appear during the scan, with progress and a **Stop** button that keeps matches already found. Changing the query, directory, or filters cancels the previous scan. Excluded and hidden directories are skipped before descending into them; symbolic links are not followed. Unreadable descendants are skipped and counted. Created and modified dates come from filesystem metadata. Searches stop at 200 matches with an indicator to refine the search. File Search requires the macOS desktop app.

### AI Commands on every task

Turn reusable Codex and Claude prompts into task-level commands. The task retains its description, provider context, related work, and local repositories while the agent runs in the configured desktop or CLI environment.

![A Station task with pull request context and reusable Codex and Claude AI Commands](docs/assets/station-ai-commands.png)

### Pull-request review

Check out a linked GitHub pull request or GitLab merge request, inspect the real diff, select exact lines, and keep inline or overall comments as local drafts until the review is ready to submit.

![Station's pull-request review workspace with a syntax-highlighted diff, inline draft, and AI Commands](docs/assets/station-review.png)

### Connected services

Connect GitHub, GitLab, Trello, Jira Cloud, Google Calendar, CalDAV, or calendar URLs. Connections are enabled per project so each workspace syncs only the context it needs.

For Jira Cloud, add a named connection with your site URL (for example `https://company.atlassian.net`), account email, API token, and scoped/unscoped token mode. Multiple sites and accounts are supported. Enable the connection in a Station project, then paste a Jira project or issue URL to connect it. Scoped tokens use the Atlassian API gateway; issue links still open on your Jira site.

Read-only Jira tokens work for personal activities, assigned issues in Tasks, and linked-task refresh. Jira worklogs appear on their recorded work date with the duration and note, plus a separate Jira hours total in daily summaries. Refreshing a day reconciles edited or deleted worklogs. Worklog reading requires Jira time tracking and worklog read access; if unavailable, Station keeps cached hours and refreshes other Jira activities. Import issues as Station tasks to work with them as project tasks. To create an issue from an unlinked local task, choose **Create Jira ticket**, select a connected Jira project and issue type, and edit its title and description. Creation requires write access and Jira project permission. Projects requiring additional fields offer **Open in Jira**; Station does not edit workflows or issue statuses. Jira Data Center and OAuth are not supported.

![Station settings showing synthetic GitHub, GitLab, Trello, and CalDAV connections](docs/assets/station-connections.png)

## From capture to action

Capture a GitHub pull request from the global overlay, promote it into Launchpad, start a prepared Codex CLI command, and continue in Station's built-in terminal with the full task context:

![Animated Station workflow capturing a GitHub pull request, adding it to Launchpad, starting a Codex CLI command, and showing the prepared prompt running in the built-in terminal](docs/assets/station-workflow.gif)

## License and time evaluation

Station is **source available**, not open source. It is licensed under the
[Business Source License 1.1](LICENSE). The license grants one time period of
ordinary production use for evaluation. After that period, continued production
use requires a paid [commercial license](COMMERCIAL_LICENSE.md); payment is not
optional even if the application remains functional or displays only a reminder.

Each released version automatically becomes available under the Apache License
2.0 four years after that version's first public distribution. Third-party
components remain under their own terms, listed in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Code contributions require acceptance of the
[Contributor License Agreement](CONTRIBUTOR_LICENSE_AGREEMENT.md). See
[CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## Development

- Install dependencies with `pnpm install`.
- Start the frontend with `pnpm dev`.
- Start the desktop app with `pnpm tauri dev`.
- Start with empty test data using `pnpm tauri dev:clean`. Each invocation uses a
  new isolated profile, leaving normal development data intact. Test data survives
  hot reloads and Rust restarts within that run. Normal first-launch defaults still
  apply, and legacy data is not imported. This command requires a debug build
  and, on macOS, macOS 14 or newer for isolated webview storage.
  Isolated test profiles remain on disk; they are not automatically cleaned up.
  Clean mode uses frontend port 1422 (normal dev uses 1420), so production,
  normal dev, and one clean dev instance can run at the same time.

### README demo captures

The README media uses synthetic data and never needs a real Station database or provider credentials. Start the frontend, then open [`http://127.0.0.1:1420/?demo=readme`](http://127.0.0.1:1420/?demo=readme). The development-only query parameter replaces browser storage with the deterministic capture fixture on each refresh; normal development URLs and production builds are unaffected.

With the development server running, regenerate both assets with:

```sh
pnpm capture:readme
```

The capture script uses a 1440×900 light-theme viewport for the main feature images and produces an optimized 1200×750, 10 fps workflow GIF covering overlay capture, project routing, Codex CLI launch, and the running terminal prompt. It captures the Inbox overlay at its native 640×228 size and the AI Agents overlay at 640×480. Set `CHROME_PATH` when Chrome is not installed in a standard location, or `STATION_DEMO_URL` when the development server uses another URL.

### Google Calendar sign-in

The published desktop Google OAuth client is compiled into the app, so Google sign-in
works without local or build configuration. The Google Calendar API must remain enabled
and the OAuth app must remain available to the intended audience in its Google Cloud
project.

The desktop OAuth flow uses PKCE and a temporary loopback callback. Its installed-app
OAuth client ID and client secret are compiled into the app and must not be treated as
confidential. User calendar credentials are stored unencrypted in the local application
database; anyone with access to that database may be able to read them.

## Release

- Run `pnpm release` to increase the patch version and build an installable local macOS DMG.
- Run `pnpm release 0.1.1` (or `pnpm release -- 0.1.1`) to set an explicit version.
- Find the finished `Station_<version>_<architecture>.dmg` installer in
  `src-tauri/target/release/bundle/dmg/`. Version dots are replaced with
  underscores, so an Apple Silicon build of version `0.6.0` produces
  `Station_0_6_0_aarch64.dmg`.

The release command synchronizes the versions in `package.json`, the Tauri config,
and the Rust package files before building. DMG releases must be built on macOS.
The local DMG build deliberately skips updater artifacts; public updater artifacts
are always built from a committed version by GitHub Actions.

Public releases are created only from bare stable version tags such as `0.10.12`:

1. Run `pnpm release <version>`, review and commit the synchronized version files.
2. Push the commit, create a tag matching the configured version exactly, and push
   that tag.
3. GitHub Actions creates a draft release, builds Intel and Apple Silicon DMGs and
   signed updater archives, validates `latest.json`, and publishes the release only
   when both architectures are complete.

The release workflow requires a repository secret named
`TAURI_SIGNING_PRIVATE_KEY`. Its matching public key is compiled into the app.
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` is optional when the key is not encrypted.
Back up the private key securely: losing it prevents installed versions from
accepting future updates. macOS bundles currently use ad-hoc signing, so users may
need to approve Station in Privacy & Security after the initial manual install.
Versions up to `0.10.11` do not contain the updater and require that one manual
bootstrap installation.

The application bundle includes the BSL, commercial license, and third-party
notices under its `legal` resources directory.

## Local-First Behavior

The app should always prefer local data first. Opening projects, tasks, and
resources must render from the local database without waiting for GitHub,
GitLab, Trello, or any other external network request.

Offline use should work for most read and organization workflows. Network
access is only required for actions that explicitly sync external metadata or
edit/modify external systems, plus a lightweight non-blocking update check at
startup and every six hours. Updates settings show the last attempted and successful
checks, the most recent check failure, and the last update installed through Station.
Automatic checks can be disabled under **Settings → Updates**; manual checks remain available. Automatic check failures are recorded without opening a dialog. Installation requires
choosing Install & Restart; checks pause while installation or restart is pending.
Provider sync may start automatically after local data has rendered when it runs
as bounded background work. Foreground syncs should show status while they run,
and no sync may block local navigation or local editing.

## Frontend Structure

The frontend is organized by component responsibility:

```text
src/
  app/                  # App orchestration and shell layout
  components/
    ui/                 # shadcn-generated or shadcn-style primitives
    common/             # reusable app-level compositions
  views/                # screen-level composition
  features/             # domain-specific UI and behavior
  lib/                  # API clients, parsers, and pure utilities
```

Prefer shadcn primitives before creating custom UI. For example, use
`components/ui/breadcrumb.jsx` for generic breadcrumb primitives, then compose
project/task-specific breadcrumb behavior in `features/navigation`. Use
`<Button size="icon">` for icon-only buttons instead of introducing a custom
`IconButton` wrapper unless the app needs additional shared behavior.

Keep domain-aware components out of `components/ui` and `components/common`.
If a component knows about projects, tasks, resources, pull requests, or
connections, it belongs in `features/*` or a screen-level `views/*` module.
