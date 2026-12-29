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

OpenAI and Claude keep separate conversations. An existing chat resumed
from a different Reddit post starts with **Include thread** unchecked.
Two windows continuing the same saved version create separate histories
if their replies diverge.

### Web search

Choose **Web** in the chat header. The setting is saved locally and
applies to new messages in all windows.

- **Auto** (default) lets the selected model decide when to search.
- **On** requires a provider-confirmed search. If the provider returns
  an answer without searching, the extension restores your draft.
- **Off** sends no web search tool. Page sharing has its own controls.

Try asking “Search the web for the latest stable Chrome release and cite
the official announcement.” The status above the reply reflects provider
events. Click the inline source links to review the evidence.

Search uses the selected provider's native tool with the existing API key.
The provider may send queries to a search service and bill search fees
in addition to tokens. Each request allows up to three search tool calls.
Availability depends on the model and account. Searching the public web
does not give the agent control of your browser or access to private tabs.

### Follow the active page

Both the side panel and the pop-out follow the active tab in the browser
window where you opened the chat. Switching tabs or navigating keeps your
messages and draft. The extension requests HTTP and HTTPS site access for
this feature. Reload the extension after updating and allow access in your
browser. Internal browser pages and restricted sites may be unavailable.

**Include page** starts checked in a new chat. Each time you send, the
extension reads the current page and sends the hostname, title and up to
24,000 characters of rendered text to your selected provider. This can
include private information on signed-in pages. Uncheck it before asking
about something else. That choice follows you across sites, including
Reddit posts, until you enable sharing again or start a new chat.

Navigation alone sends nothing. **Summarize** turns sharing on and drafts
a question. The general reader skips standard form fields and editable
regions. It does not capture screenshots, embedded frames or video.

### Customize a website

With **Include page** enabled, ask in chat to change the green Code
button beside Add file to red. The model can call `inspect_dom` and
`edit_dom` during a conversation, including on follow-ups. Inspection
shares matching visible labels, nearby text, element classes, roles and
computed styles. Edits target individual inspected elements and can
change inline styles or replace plain leaf text. Results go back to the
model. These tools require a model that supports function calling.

Review changes directly on the page. Choose **Undo** to discard the
live preview or **Save for site** to persist it locally. Closing chat
discards a pending preview. **Customize → Remove saved chat edits**
removes persisted DOM edits. Saved edits use element paths and may stop
matching after layout changes. The separate Customize editor saves its
own CSS rules.

Alternatively, click **Customize** in the source bar and describe a visual change, such as
“Hide the sidebar and make paragraphs 19px.” Choose **Preview changes**.
Review the page and the proposed rules. You can request refinements,
discard the preview, or choose **Save for this site**. Closing the editor
discards an unsaved preview. **Remove saved changes** restores the site.

Rules are local to this browser profile and apply on all paths of the
exact hostname, across HTTP and HTTPS, even when chat is closed. Separate
subdomains have separate designs. Reload tabs open during an extension
update. Changes to the site's markup may break a saved design.

Preview is a separate model request, independent of Include page and Web
search. It sends the hostname, a sample of element names, IDs and classes,
current customization rules and the request. IDs and classes may contain
site-specific identifiers. Applying a saved style needs no model call.

The extension accepts a limited set of colors, typography, spacing, sizing,
alignment and hiding rules on simple selectors. It runs no model-generated
scripts. Embedded frames and shadow DOM are outside the scope of the editor.

### Reddit

Open a Reddit post with the chat open. The side panel follows the active tab
and shows the source subreddit. Ask a question in your own words or use
**Summarize** to fill in a request, then press Enter.

With **Include thread** checked (the default on Reddit posts), each send
reads the original tab and includes one fresh snapshot with the request.
It contains the title, post text, available image descriptions and loaded
comment text with reply relationships. The count on your message shows how many comments went to
the model. Expand more replies on Reddit and send again to refresh.

Long threads are shortened to 10,000 characters of post text and up to
150 comments with a combined 24,000 characters. Uncheck **Include thread**
to skip the snapshot. Earlier chat replies remain in the conversation.

### Ask about Reddit post images

Ask “What does the screenshot in the main post show?” or check **Post
images** before sending. Common image words automatically check this
box. You can override it for the current message. It requires **Include
thread** and a model that accepts images.

When checked, the extension fetches up to four images found in the main
post from i.redd.it, preview.redd.it and external-preview.redd.it. It
uses a static frame, scales the longest edge to at most 2,048 pixels
and sends the pictures with your message. Image input may cost extra.
The chat shows thumbnails and how many were included. If none load,
the draft stays editable. Uncheck **Post images** and paste a screenshot
to provide the image yourself.

Post images are kept with the saved chat for display. Follow-ups send fresh post
images only when the box is checked again. Manually attached images still
follow the history behavior below.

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
Run `npm test` to build and test local history, Markdown rendering and the chat adapters with simulated streams.

## Structure

- `public/` contains the manifest and popup HTML copied into the build.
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
