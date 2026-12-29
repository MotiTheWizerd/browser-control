# Writing Assistant

A Manifest V3 Chrome extension written in strict TypeScript.

## Provider settings

Open the gear, choose OpenAI or Anthropic and enter the corresponding API
key. Pasting a key or opening a provider with a saved key fetches its
full model list, sorted by creation time (undated entries last).
Use **Refresh models** to check again. Results include specialized models
such as image or audio models that may be unsuitable for chat.
Search by model ID, choose a model and save. You can configure both
providers before saving. The last provider shown becomes active.
Suggestions are available offline and may differ from your account.

**Save settings** remembers each API key in this Chrome profile across
reloads, updates and browser restarts. Leave the field empty to keep a
saved key, paste a new one to replace it, or click **Forget key** to
remove that provider's saved credential. Only the model catalog is
cached in session memory. Keys from versions before 0.7.1 need to be
entered once more because reloading clears the previous session.

Keys are encrypted with Web Crypto using AES-GCM. The extension stores
the encrypted values locally and keeps the non-exportable encryption
key in its own IndexedDB. Nothing syncs between devices. Anyone able
to run code inside this extension profile could still use the keys.
Use a trusted profile and keep the unpacked extension in the same
folder so its extension ID stays the same. Uninstalling the extension
or erasing its data removes saved keys.

## Chat

Press **Enter** or click the arrow to send. **Shift+Enter** adds a line.
Replies display Markdown as they stream, including headings, lists, quotes,
code, links and tables. The chat and composer use 16 px text by default
and 17 px in windows at least 600 px wide. Your messages stay literal.
Use the square button to stop a reply.
If a reply fails or you stop it, the draft returns for editing.

Opening the panel starts a fresh chat. **+** in the header starts another one.
Sending includes the current message
and completed turns from the selected conversation. Changing models
within the same provider keeps that context. The extension uses the OpenAI
Responses API with `store: false` and the Anthropic Messages API. Provider
data policies and API charges apply.

### History and resume

Use the clock icon in the header to open **Chat history**. Filter by
opening words, model, provider or site. Select a chat to restore its
messages, provider and most recent model in this window. Opening history
and resuming a chat use no model requests. Choose **+ New chat** for a
blank conversation. The trash button deletes one saved chat and its images
after confirmation. It does not delete data held by a provider.

Starting with 0.9.0, completed exchanges are automatically saved to this
Chrome profile in IndexedDB. Chat history includes sent messages, images,
source labels and citations. It is stored locally without additional
encryption. API credentials are stored separately. Unsent drafts,
interrupted replies and raw page snapshots are excluded. History stays
local across restarts and updates with the same extension ID. Uninstalling
or clearing extension data removes it. Earlier versions kept no archive
to import.

OpenAI and Claude keep separate conversations.
Two windows continuing the same saved version create separate histories
if their replies diverge.

### Web search

Choose **Web** in the chat header. The setting is saved locally and
applies to new messages in all windows.

- **Auto** (default) lets the selected model decide when to search.
- **On** requires a provider-confirmed search. If the provider returns
  an answer without searching, the extension restores your draft.
- **Off** sends no web search tool. Browser actions remain available.

Try asking “Search the web for the latest stable Chrome release and cite
the official announcement.” The status above the reply reflects provider
events. Click the inline source links to review the evidence.

Search uses the selected provider's native tool with the existing API key.
The provider may send queries to a search service and bill search fees
in addition to tokens. Each request allows up to three search tool calls.
Availability depends on the model and account. Searching the public web
does not give the agent control of your browser or access to private tabs.

### Control the browser from chat

Ask “Can you move to Reddit?” or “Switch to the open Reddit tab and
summarize the discussion.” The agent can switch to an existing tab, open
a missing site, inspect the destination and continue in the same turn.
The side panel and the pop-out both operate in their original browser
window. Use a model with function calling. The action log above a reply
shows the browser tools the extension ran. The header follows the
current site. New and restored messages show only your own message text
and attachments.

The extension always offers the browser tools, including in resumed
conversations. Each turn starts with the current hostname, the message
and chat history. The model requests tab titles, page contents, visual
context and element details as needed. This can include private text on
signed-in sites. Raw tool results stay out of saved chat history. A reply
can quote them. Browser tool calls can take multiple model requests and
incur additional costs.

| Task | Example |
| --- | --- |
| Navigate | “Find my existing GitHub tab. Go back one page.” |
| Manage tabs | “Duplicate this tab and pin the copy.” |
| Read | “Compare the tables on these two tabs.” |
| Inspect | “Find the pricing link and show me the section.” |
| Interact | “Fill the search field with TypeScript, then press Enter.” |
| See | “Take a screenshot of this viewport and tell me what is clipped.” |
| Edit | “Make the green Code button next to Add file red.” |
| Rename | “Rename the sidebar button from ChatGPT to GeePee, save it, refresh and verify it.” |
| Keep changes | “Save those changes for this site.” |
| Revert | “Undo the preview” or “Remove all saved changes for this site.” |

For a protected step, the composer shows the action and site. Type
**approve** to authorize that step once. Any other reply declines and
blocks further browser actions for the turn. Stop interrupts the turn.
Actions already performed can remain in effect.

The extension asks before screenshots, closing a tab, removing saved
site edits, pressing Enter and clicking most controls. Ordinary link
navigation, opening tabs, filling fields, choosing options and changing
styles can run immediately. Some sites autosave or act on input and
navigation. Review sensitive work before asking the agent to interact.
The extension skips password inputs and filters common sensitive fields.
Screenshots can contain any visible information.

The manifest requests `<all_urls>` to allow screenshot capture after a
tab switch. Page scripts run on HTTP and HTTPS. Browser-internal pages,
protected pages, embedded frames and shadow DOM are outside the editor.
A website may ignore synthetic input. The agent cannot execute arbitrary
JavaScript. Each turn is limited to 16 provider rounds and 32 browser
calls. If you change tabs manually during a request, send a new message
to continue on the new tab.

### Finding a control and verifying an action

- **Inspect** with `inspect_page`. The agent gets a map of rendered
  controls with roles, accessible names, labels, nearby text, state,
  bounds and fresh handles. Ordinary field values can include unsent
  drafts and are limited to 240 characters. Filter by role, query or
  nearby context. Each page contains up to 30 controls.
- **Act** with `act`. An inspected handle or a locator can identify a
  single target. For example, specify a button called Code near Add file.
  The resolver checks names, labels, text and context, with simple CSS
  selectors available as a fallback. Ambiguity returns candidates.
  The agent can focus, hover, scroll to a target, click, double-click,
  right-click, fill, append text, press keys, select options, check,
  uncheck, toggle, drag, resize and set sliders. Protected interactions
  still require approval. Changes to form fields and drag or resize
  actions can take effect immediately.
- **Wait** with `wait_for`. The agent can wait up to ten seconds for
  a control to appear, disappear, become enabled or change state, or
  for navigation to finish. A timeout returns an unmet condition.
- **Verify** with `verify`. A click can be dispatched without proving
  that a submission succeeded. The agent can inspect a subsequent
  dialog, message or other postcondition. Ambiguous or stale controls
  require another inspection.

For a visual-only task, the agent can request a fresh screenshot and
use its capture ID and viewport coordinates. Each coordinate action
requires approval. A capture expires after 90 seconds, after another
capture, or when the current viewport no longer matches. The extension
uses page events. Apps that require trusted hardware input, native
browser menus, and some canvas or remote-desktop widgets may ignore
these events. The browser permissions are unchanged.

### Local website changes

The agent edits styles and plain text directly on inspected elements.
Ask for refinements in chat. A preview belongs to the current document.
Save before closing chat, reloading, navigating away or popping out.
Changes saved locally for the exact hostname apply across paths,
including after restarting the browser. Markup changes can break saved
element paths. Resetting a site clears both chat edits and older styles
saved in the former customization editor.

For a nested control label, the agent can call `replace_text` with a
fresh inspection ID, the exact original text and a replacement. The
extension changes one visible text node, preserves icons and event
handlers, and updates matching accessibility labels and titles.
Unsaved previews survive in-page redraws. Ask the agent to save the
change before refreshing. After a reload, it can inspect the new label
again to verify persistence.

Matching uses a control identifier, enclosing region or structural path
on the same hostname. A missing or ambiguous match leaves the page
unchanged. Labels drawn as images or split across multiple text nodes
are unsupported. A local rename only changes the view in this browser
profile.

### Reddit

Ask for a summary of a post and its comments. The reader can extract
10,000 characters of post text and up to 150 loaded comments with a
combined 24,000 characters. Expand more replies and ask the agent to
read again. The generic reader returns up to 24,000 characters of page
text. The agent can also scroll and read the current viewport.

For a visual question the model can request up to four Reddit-hosted
images from the main post. These are scaled to a maximum of 2,048 pixels
on the longest edge. Choose a model with vision support. Tool images
and approved screenshots are sent for the current turn. Manual image
attachments follow the history behavior below.

### Send images

Choose a model that accepts images. Use the paperclip, paste a screenshot
with **Ctrl+V**, or drop image files into the chat. You can attach up to
four PNG, JPEG or WebP files per message, each up to 7 MB and 8,000 pixels
per side. Click a preview to remove it. Send with or without a caption.

Attachments stay in memory until you send them. The provider receives
the original image files, which may include metadata. Check for sensitive
details before sending. Follow-ups resend the images in that provider's
conversation and may incur additional charges. Use **+** to start
without previous images.

## Build and load

1. With Node.js and npm installed, run `npm ci` and then `npm run build`.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Choose **Load unpacked** and select the project's `dist` folder.
4. Open **Writing Assistant** from Chrome's Extensions menu. A green dot
   and **Ready** confirm the worker replied. The chat opens in
   the browser's side panel. The pop-out button moves the open chat, with its
   draft, to a floating window. Choose a text model in Settings before sending.
5. Press **Ctrl+Shift+Y** to open the panel. If another extension already
   uses that shortcut, the chat links to Chrome's shortcut settings.

After edits, run `npm run build` again and click **Reload** on the extension
card. The build replaces `dist`. Run `npm run check` for type checking alone.
Run `npm test` for the build and automated tests, including simulated
provider calls. For a browser test, run
`BROWSER_BIN=/usr/bin/brave-browser node scripts/browser-smoke.mjs`
after building, adjusting the executable path as needed. It uses a
temporary profile, fixture pages and scripted model responses. It checks
the extension in the browser without using an API key. Additional
checks exercise the registry directly against local controls, including
an editor that gets replaced, a button under an overlay and a canvas.

## Structure

- `public/` contains the manifest and popup HTML copied into the build.
- `src/content/` contains the control resolver and input handlers.
  The build bundles them with dom-accessibility-api into `dist/dom.js`.
- `src/browser/` holds the shared typed tool registry and browser actions.
  Register a schema and handler together. The registry builds provider
  definitions and validates arguments before dispatch. The context
  tracks the active tab and document through each turn.
- `src/popup/` handles settings and chat. The page owns each request
  and aborts it on close. It sends `extension.ping` when it opens.
- `src/popup/markdown.ts` formats assistant replies with the local markdown-it
  browser module and styles them with `public/markdown.css`. The renderer
  escapes embedded HTML, shows image descriptions and links only to HTTP
  or HTTPS URLs. Follow-ups use the original Markdown.
- `src/background/` opens the side panel on toolbar or shortcut activation.
  It registers the message listener at module load so Chrome
  can wake the worker for incoming messages.
- `src/shared/messages.ts` defines the event names and validates message
  types at the boundary between contexts.
