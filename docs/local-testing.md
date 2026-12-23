# Test the local editor

This guide is for a person who tests the local editor with the executable. You do not need this repository or Bun.

The local editor is a prototype. It edits the content of one legacy deco site (Fresh/Deno) from its folder on your computer. It writes the files in `.deco/blocks`. It does not commit, push or publish.

## Before you start

You need these items on your computer:

| Item | How to check |
|---|---|
| The git checkout of the site (a folder that has `.deco/blocks`) | The folder has `deno.json` and `.deco`. |
| git | `git --version` shows a version. If not, install it from `https://git-scm.com/downloads`. |
| Deno | `deno --version` shows a version. If not, install it from `https://deno.com`. |
| The executable for your computer | See the table below. |

| Computer | File |
|---|---|
| Mac with Apple silicon (M1 or newer) | `deco-editor-local-darwin-arm64` |
| Mac with an Intel processor | `deco-editor-local-darwin-x64` |
| Windows (64-bit) | `deco-editor-local-windows-x64.exe` |
| Linux (x64) | `deco-editor-local-linux-x64` |

Use a branch for your test. Do not test on the main branch of the site.

## Run on macOS

1. Unzip the file. Move the executable to a folder that you know, for example `~/Downloads`.
2. Open the Terminal app.
3. Go to the folder of the site: `cd /path/to/site`.
4. Start the dev server of the site: `deno task dev`. Wait until it shows `http://localhost:8000`. Keep this window open.
5. Open a second Terminal window.
6. Let macOS start the file (one time only): `xattr -d com.apple.quarantine ~/Downloads/deco-editor-local-darwin-arm64`.
7. Start the editor: `~/Downloads/deco-editor-local-darwin-arm64 /path/to/site`.
8. The browser opens the editor at `http://localhost:8799`. If it does not, open the address that the Terminal shows.
9. To stop the editor, press Ctrl+C in its window.

The executable has no Apple developer signature. If you skip step 6, macOS refuses the file. If `xattr` shows "No such xattr", the file has no block: continue. Without the Terminal, you can do this instead: try to open the file one time, then open System Settings, "Privacy & Security", and click "Open Anyway". On macOS 14 or older, you can right-click the file and select "Open".

## Run on Windows

1. Unzip the file. Move the executable to a folder that you know, for example `Downloads`.
2. Open PowerShell (or Windows Terminal).
3. Go to the folder of the site: `cd C:\path\to\site`.
4. Start the dev server of the site: `deno task dev`. Wait until it shows `http://localhost:8000`. Keep this window open.
5. Open a second PowerShell window.
6. Start the editor: `& "$HOME\Downloads\deco-editor-local-windows-x64.exe" C:\path\to\site`.
7. If Windows shows "Windows protected your PC" (SmartScreen), click "More info", then "Run anyway".
8. The browser opens the editor at `http://localhost:8799`. If it does not, open the address that the window shows.
9. To stop the editor, press Ctrl+C in its window.

The executable has no publisher signature. That is why SmartScreen shows the message.

## Options

| Option | Default | Meaning |
|---|---|---|
| `<site folder>` or `--site <folder>` | The current folder | The checkout of the site. |
| `--preview <url>` | `http://localhost:8000` | The dev server of the site. |
| `--port <number>` | `8799` | The port of the editor. If it is in use, the editor uses the next free port. |
| `--no-open` | | Do not open the browser. |
| `--help`, `--version` | | Show the options, or the build. |

The variables `EDITOR_SITE_DIR`, `EDITOR_PREVIEW_URL`, `EDITOR_PORT` and `EDITOR_PREVIEW_MODE` also work. An option wins over a variable.

## What works

- The Editor: the page list, the sections of a page, the form of each section, and the preview of the page.
- Content: the saved blocks of the site.
- Blog: posts, authors and categories, when the site has the deco blog app. They are files in `.deco/blocks` too (`collections%2Fblog%2Fposts%2F<id>.json`).
- Each edit goes to its file in `.deco/blocks` after a moment. There is no "Save" button.
- "Review N changes" shows the files that are different from the last commit, with their code before and after. "Discard" puts a file back to the last commit.
- The JSON view of a block.
- New pages and page deletion. A deleted page comes back if you discard its change before you commit.
- If a file changed outside the editor after you opened it, a save of that block asks which version to keep.

## What is hidden or different

- No sign-in, no organizations, no deco Studio.
- No publish, releases, experiments, calendar, monitoring, hosting or settings. The draft selector shows one draft: "Working tree".
- No site switcher: the rail shows the site with a "Local" mark.
- No asset upload. Type or paste an address in an image field.
- No notice when a file changes outside the editor. Load the page again to see the change.

## Publish your changes

The editor only changes files. You publish with git, as you do for code:

1. Look at the changes: `git status` and `git diff` in the folder of the site, or your git client.
2. Commit the files in `.deco/blocks`.
3. Push the branch. Open a pull request if your team uses them.

## Problems

| Message or symptom | Do this |
|---|---|
| "has no .deco/blocks folder" | Give the top folder of the site's checkout. Put a path that has spaces in quotes. |
| "The git command was not found" | Install git. Open a new terminal window. |
| "is not a git repository" | Use the folder that you cloned with git, not a copy from a zip file. |
| "Preview: ... (NOT RUNNING)", or the forms do not load | Start `deno task dev` in the folder of the site. Then load the editor page again. |
| The dev server uses another port | Start the editor with `--preview http://localhost:<port>`. |
| "The port 8799 is in use" | Another copy of the editor runs. Use the address that the new one shows, or stop the old one. |
| The page shows `bad_host` | Open `http://localhost:<port>`, with the name `localhost`. |
| macOS: "cannot be opened" or "is damaged" | Do step 6 of "Run on macOS". |

## Known limits

- This is a prototype. Use it on a test branch.
- It works for one site for each run. To edit a second site, start a second copy with the other folder.
- "Discard" also removes a change that you made to that file outside the editor, if you did not commit it.
- If the runtime of the site is old, the preview loads the full page again after each edit.
- The editor listens only on your computer. Another computer cannot open it.
- The executables are not signed. Only the Mac (Apple silicon) file was run in a full test. The other files were only built.
