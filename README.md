# Asa

Chrome/Edge "New Tab" page extension. Based on [Clear Morning](https://github.com/SaltyAom/clear-morning).

<img width="3420" height="2146" alt="screenshot-1771258894194" src="https://github.com/user-attachments/assets/1d14912f-0e0f-468b-a068-2faaa3cfb723" />

Features:

- Personal frecency-based suggestions that learn from your usage
- Google search suggestions
- Configurable command prefixes and pinned links
- Video/image backgrounds
- Weather forecast with UV index
- Keyboard-driven navigation (vim keys supported)
- Optional sync service to back up suggestions to a local file

## Setup

1. Clone the repo
2. Go to `chrome://extensions`, enable Developer Mode, click "Load unpacked", select the repo directory

## Commands

Type a command prefix followed by a space and your query:

| Command | Action               |
| ------- | -------------------- |
| `yt`    | YouTube search       |
| `gh`    | Go to GitHub path    |
| `ask`   | Perplexity search    |
| `gpt`   | ChatGPT conversation |
| `cl`    | Claude conversation  |
| `bg`    | Switch background    |
| `set`   | Extension settings   |

### Shortcuts (no space needed)

| Shortcut   | Action                             |
| ---------- | ---------------------------------- |
| `:`        | `http://localhost:<query>`         |
| `//`       | `https://<query>`                  |
| `<number>` | Go to pinned link at that position |

## Keyboard Shortcuts

| Key                    | Action                                      |
| ---------------------- | ------------------------------------------- |
| Arrow Down / `Ctrl+j`  | Navigate to first suggestion                |
| `j` / `k`              | Next / previous suggestion (in dropdown)    |
| Arrow Left / Backspace | Return to search box                        |
| Tab                    | Fill search box with highlighted suggestion |
| Enter                  | Navigate to selected suggestion             |
| Escape                 | Close dropdown / unfocus search             |
| `` ` `` (backtick)     | Toggle UI visibility                        |
| `t`                    | Toggle 12/24-hour time format               |

## Customizing Backgrounds

1. Add your file to the `backgrounds/` directory
2. Add the filename to `BACKGROUND_FILES` in `scripts/background.js`

Supported formats: `.mp4`, `.webm`, `.mov`, `.jpg`, `.jpeg`, `.png`, `.gif`, `.webp`

## Customizing Pins

Edit the `Pins` array in `scripts/config.js`:

```javascript
const Pins = [
  { href: "https://instagram.com", icon: `<svg ...>...</svg>` },
  { href: "https://github.com", icon: `<svg ...>...</svg>` },
]
```

## Customizing Commands

Edit the `providers` array inside `LinkProviders` in `scripts/config.js`:

```javascript
{
  id: "youtube",
  prefix: "yt ",
  match(search) { return search.startsWith(this.prefix) },
  link: (search) => `https://www.youtube.com/results?search_query=${encodeURIComponent(search.slice(3))}`,
  icon: () => `<svg ...>...</svg>`,
},
```

To add a command with a custom dropdown (like `bg`), add a `suggest` function that returns `[{ label, href }]`.

## Personal Suggestions

Asa builds a personal database of your frequently visited URLs, ranked by frecency (frequency + recency). On first use, an onboarding flow lets you import data from your browser history, bookmarks, and top sites.

### Settings

Type `set ` in the search bar to access settings:

| Command                       | Action                                   |
| ----------------------------- | ---------------------------------------- |
| `set sync-interval <minutes>` | How often to push to the sync service    |
| `set sync-port <port>`        | Port the extension finds the service on  |
| `set sync-connect`            | Use the sync file again after a reset    |
| `set suggestions-reset`       | Clear database and re-trigger onboarding |
| `set suggestions-export`      | Export suggestions to a JSON file        |
| `set suggestions-import`      | Import suggestions from a JSON file      |

While the sync service runs, `set suggestions-reset` asks whether to erase the sync file too. If you keep the file, this browser stops using it until you choose "Set up sync" in onboarding or run `set sync-connect`, which combines the file with your current suggestions. If you erase it, the service keeps the old version next to it as `.bak.1`, until later saves replace it.

## Sync Service

An optional Go-based service that backs up your suggestion database to any path on your filesystem.

### Building

Requires Go 1.22+:

```bash
cd sync
go build -o asa-sync .
```

Or cross-compile for all platforms:

```bash
cd sync
make all
```

### Usage

```bash
# Start the service (listens on localhost:19532)
./asa-sync start

# Register as a startup service (auto-start on boot)
./asa-sync install

# Remove from startup
./asa-sync uninstall
```

The service stores its config in `config.json` next to the binary:

```json
{
  "filePath": "/path/to/asa-suggestions.json",
  "port": 19532
}
```

Restart the service after editing it, and run `set sync-port` in Asa if you changed the port. Neither value can be changed over HTTP.

Keep the binary in the `sync` folder of the extension you loaded. On first start it writes a random secret to `sync/token`, which the extension reads from its own folder and sends with every request. The service refuses requests without that secret, from any other origin, or addressed to any host but `localhost` or `127.0.0.1`. It works out the extension's ID from the folder path; if sync is refused with "Origin not allowed" (Windows, an extension loaded from another folder, or a path spelled differently), copy the ID from `chrome://extensions` into `config.json` as `"extensionId"`. An extension loaded from another folder also needs a copy of `sync/token` in its own `sync` folder.
