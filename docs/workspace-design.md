# OrbitBot workspace

## 1. Find and open writing

Home uses the editor’s paper background, serif headings and green actions. A compact greeting and document count lead into creation and discovery. A single collection switches between Recent (six most recently edited), All documents and Favorites. This keeps each note visible once. Grid cards emphasize previews, list rows favor browsing. Each card shows the note’s icon, an optional cover, its parent, and edit time. For untitled notes, the card and its screen reader label use the first line without changing the saved title. The star toggles a favorite and the ellipsis opens organization actions.

The sidebar keeps local tree filtering and a scrollable tree with account controls below. Workspace search ranks title matches ahead of body matches and shows surrounding text. Arrow keys move the selection, Enter opens the result and Escape closes the dialog. Cmd/Ctrl+K in the editor remains the link shortcut. Search includes active notes in the current workspace only. Grid or list is a per-workspace browser preference.

## 2. Organize and resume

Projects and folders are named, writable overview pages in the existing parent tree. A project is a top-level collection when created. A folder can sit inside another page. Open a collection to see its children, create a page there or edit the overview. Moving a page keeps its descendants. Existing cycle, ownership, archive and Trash rules still apply. A breadcrumb leads back through the hierarchy. The tab strip remembers open page IDs for the current workspace in this browser tab. Closing a tab leaves its document intact.

The template gallery previews starter content before creating a regular editable note. Meeting notes, a checklist, journal and project brief complement the blank document. Creation can target a collection or the workspace root.

## 3. Work across notes

My tasks collects native checklist items. Each row shows its source, due date, priority and completion control. Filter by open, today, overdue, upcoming and completed. Date comparisons use local calendar days. A task update must preserve formatting and use the source revision. Quick capture saves a separate note without changing the active editor or its selection. Internal links use document IDs and show backlinks, including after a rename. Split view keeps the main editor and a second editable document side by side on wide screens and stacked on phones. Avoid two editable copies of one note.

## 4. Ask across notes

Workspace AI starts with no notes selected. A user selects sources before asking for unfinished work, a summary, related notes or a weekly report. Show the source list, scope and any excerpt limits before sending. Use the existing authenticated AI endpoint, quotas and retry behavior. Ground responses in the selected notes and let users return to the sources. No background AI scans. Keep the conversation separate from ordinary editing and clear it on workspace changes.

## Interaction details

| Location | User action | Result |
| --- | --- | --- |
| Home | Choose Recent, All documents or Favorites | Changes the collection while retaining the selected grid or list layout. Recent uses the latest six edit timestamps. |
| Home or sidebar | Press Cmd/Ctrl+K outside the writing area | Search matches titles and text, showing the parent path and nearby words. The sidebar search field still filters its own tree. |
| Home | Choose Project, Folder or Templates | Set a name and location. The template preview uses the same headings and checkboxes that will appear in the document. |
| Editor | Select a parent in the breadcrumb | Opens the parent overview. Select a child to open its page, or use Child note or Subfolder to add one. |
| Editor | Click a tab, × or ＋ | Switch notes, close one tab, or create a note near the current page. Closing the last tab returns Home. Focus mode hides these controls. |
| Home or editor | Press Alt+N or choose Quick capture | Enter a note and an optional title. Save adds it at the root. A failed request leaves the text in the dialog. |
| Editor | Type two opening square brackets and a title | Arrow keys and Enter choose a suggestion. Finishing both closing brackets resolves a unique, exact title. Link note opens a search dialog for the same operation. |
| Linked note | Choose Backlinks | Open a note that links here. The link keeps its original label after the destination is renamed. Archived and trashed notes are outside the active library. |
| Editor | Choose Split view and a different document | Edit both bodies. The second pane offers bold, italic and undo. The main editor owns the writing dock. Open the second note as the primary note to use the full toolbar. |
| Home | Open My tasks | Check off tasks, reopen them from Done, set or clear their dates, or assign High, Medium or Low priority. Select a task title to jump to the checklist in its source. |
| Home | Open Workspace AI | Select the main note and up to three references. Pick a prompt or enter a question, then choose Ask AI. The answer offers Copy and shortcuts to open each selected source. |

## Layout and state

Home groups frequent actions above the collection controls. The editor keeps its tabs, path and note actions immediately above the title. Tabs scroll horizontally. At 950 CSS pixels or less the second document sits below the first. Task date and priority controls wrap below the source on narrow phones. Dialogs support Escape and scroll within the viewport.

The V5 migration gives existing documents the kind `note`. Projects and folders share the same document IDs, parent relationships, access checks, revisions, history and archive operations as notes. Per-workspace view preferences live in local storage and open tab IDs in session storage. The workspace is loaded before tab IDs are reconciled with available notes.

Tasks are native Tiptap task items. The checked, dueDate and priority attributes persist in JSON and in the HTML copy. Dates are local calendar days without a time zone. Open includes undated tasks, Today and Upcoming require a date, and Overdue excludes completed tasks. Each edit changes a single task node and enters the same revision-checked save queue as writing.

Split view gives each note its own editor, undo history, save timer and local draft. Going Home or opening the second note in the main editor closes the second pane and keeps the note. Signing out clears the second pane before the guest workspace loads.

## AI scope and recovery

The source picker starts empty on every opening. Edited this week selects up to four notes most recently edited since Monday in local time. This shortcut selects documents by edit time. Their contents may describe events from earlier weeks. The related-note suggestions use shared words, a shared parent and internal links locally. Suggestions are excluded from a request until selected.

A workspace request sends the primary document ID and revision, a map of up to three reference IDs and revisions, and the question. The server validates ownership, workspace, active status and revision before reserving usage. It preserves checklist status, dates and priorities in the text. The main note uses the existing context budget and each additional note contributes at most 1,200 UTF-8 bytes. Long notes can omit important details. Source buttons identify the selected notes and do not certify individual claims.

Each request is read-only and independent. There is no chat history or automatic edit. Closing the dialog or choosing Stop cancels the browser request and ignores late replies. A provider call already in progress can count toward usage. Retry sends a new request. If another device has changed a source, reload the workspace and review the current version before asking again.

## Mobile workspace

At 760 CSS pixels and below, Home defaults to a compact list unless you already chose a layout. Use the bottom bar for Home, Tasks, AI and More. Tap the floating plus for a blank note, Quick capture, project, folder or template. Search opens a full-screen picker. Choosing a result remembers up to four queries for that workspace in this tab. Clear history removes them.

Swipe a card right to toggle its star or left to archive it. Undo remains available for six seconds. Archive a page with children through the card menu because archiving moves its children to the root.

In the editor, Tabs switches among open notes. The ellipsis opens note actions including search, links, backlinks, word count, history and focus mode. Phones use note switching in place of opening a second pane. An existing desktop split stacks when you resize the window. Hold the block handle to insert below or move a block. Drag it directly to reorder. Swipe the writing toolbar sideways for additional commands.

Drag the assistant handle to change the sheet height, tap it to expand, or use the minus button to minimize. The full sheet includes saved chat controls. The sheet adjusts to the visible area above the software keyboard.

### Installation and offline writing

On supported browsers, install OrbitBot from the browser menu. The manifest includes shortcuts for Quick capture, My tasks and Search. Installation and shortcut support depend on the browser and operating system.

After an online visit over HTTPS or localhost, a service worker keeps an offline writing page available for launches at the workspace root. Only the offline page and its script enter the service worker cache. The workspace and AI still require a connection to load. An already open editor continues to use the existing local draft and sync system.

Offline launch gives you a separate draft in the current tab's session storage. Keep that tab open. Once connected, choose Return to workspace, check the destination account and save in Quick capture. Closing the tab can discard an offline draft.
