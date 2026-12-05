# Shanling Q2 Wireless File Transfer

> **Unofficial project.** Q2 Transfer is not made, endorsed or supported by
> Shanling. See the [disclaimer](#disclaimer).

A friendlier, English replacement for the Shanling Q2's built-in Wi-Fi file
transfer page. It runs on your computer, talks to the player over Wi-Fi, and
gives you a modern file manager in your browser:

- Browse the SD card as a list or as an album-art grid
- Upload files or whole folders (drag and drop anywhere), with a queue,
  progress, speed and time left. Each file is checked after it arrives.
- Rename and move files and folders (the player can't do this itself, see below)
- Create folders, and delete with confirmation
- Search the whole card
- Add missing album covers: find every album without one, look covers up on
  MusicBrainz and iTunes, review them and save them in one go, or use your
  own image
- Preview tracks in the browser (MP3, FLAC, WAV, OGG, OPUS, M4A, AAC, AIFF)
- Light and dark mode, keyboard shortcuts

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-grid-dark.png">
  <img alt="Album art grid" src="docs/screenshot-grid.png">
</picture>

## Running it

You need [Node.js](https://nodejs.org) 22.18 or newer (the LTS version is fine).

**Windows:** download or clone this repository, then double-click `start.cmd`.

**Linux / macOS:** run `./start.sh`.

The first start installs dependencies (about a minute). After that, Q2 Transfer
opens in your browser at <http://localhost:8890>. Close the terminal window
(or press Ctrl+C) when you're done. Nothing keeps running in the background.

It connects to the player at `192.168.4.37:8888` by default, the address the
Q2 shows when Wi-Fi file transfer is on. If yours is different (for example on
another network), change it in Settings. Your choice is saved in `config.json`.

You can also start it from a terminal with `npm start`, optionally with
`-- --device 192.168.1.20:8888 --port 8890 --no-open`.

## How it works

The Q2's transfer service is a handful of bare-bones CGI programs. They have
no rename/move, report errors by hanging up, silently drop files they don't
like, and don't allow other web pages to call them. [docs/API.md](docs/API.md)
documents everything that was found.

Q2 Transfer is a small local server (Node.js, no runtime dependencies) that
sits between your browser and the player and handles all of that:

| The player's quirk | What Q2 Transfer does |
|---|---|
| No rename or move | Copies the item to the new name/place, checks every file arrived with the right size, then deletes the original. If anything fails or you cancel, the partial copy is removed and the original is untouched. |
| Unsupported file types are silently discarded | Skips them before uploading and tells you which ones. Folders containing them can still be moved; those files stay behind, after you confirm. |
| Uploads silently overwrite | Checks first. Files already there with the same size are skipped, so re-dropping a folder after an interrupted upload sends only what's missing. If a file with the same name has a different size, it asks whether to replace or skip it. |
| Uploads into missing folders are silently lost | Creates the folders first, so dropped folders keep their structure. |
| Only the first file of a multi-file upload is kept | Sends one file per request, in a queue. |
| Filenames with `+` or `%` get mangled | Encodes names so they arrive exactly as written. |
| Errors are reported by closing the connection | Turns them into clear messages. |
| No partial downloads (seeking) | Emulates them, so you can seek in the preview player. |

Renames and moves run at about 2 MB/s, because every file goes to your
computer and back. A typical album takes a minute or two.

### Album covers

The Q2 shows a `Folder.jpg` in an album's folder as its cover. **Missing
covers** checks every album on the card, reads the first track's tags
(artist, album, and MusicBrainz IDs if the files were tagged with Picard), and
looks each album up:

1. [MusicBrainz](https://musicbrainz.org) and its
   [Cover Art Archive](https://coverartarchive.org), an open, community-run
   music database;
2. the [iTunes Search API](https://performance-partners.apple.com/search-api),
   when MusicBrainz has no confident match.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-covers-dark.png">
  <img alt="Missing covers" src="docs/screenshot-covers.png">
</picture>

Matches that look certain are ticked for you. Check the rest, then save them
together. Covers are saved as 500 × 500 baseline JPEGs under 100 KB, the kind
of image small players display reliably. Albums whose music files already have
a cover inside them are listed separately. **Add cover** / **Change cover** in
an album folder does the same for one album, and also accepts an image from
your computer (dropped or picked; non-square images are cropped to the centre).

The server only listens on `localhost`, and rejects requests from other
websites. Note that the player's own transfer service has no password, so
anyone on your Wi-Fi can reach it while transfer mode is on.

Cover lookup is the only thing that goes online. It sends just the artist and
album names (or MusicBrainz IDs) to MusicBrainz and iTunes, and downloads
images only from the Cover Art Archive and Apple. You can turn it off in
Settings; adding your own images still works.

## Development

```sh
npm install
npm run dev     # server with auto-restart + Vite dev server at http://localhost:5173
npm test        # tests run against a fake Q2 that reproduces the real one's quirks
npm run check   # type-check server and UI
npm run demo    # try the UI with a fake player, a sample library and fake cover services
```

- `server/`: the local server. `device.ts` is the only code that talks to the
  player; `jobs.ts` does rename/move; `library.ts` does search and shows
  covers; `covers.ts`, `artwork.ts` and `tags.ts` find and add missing ones.
- `web/`: the Svelte 5 UI, built with Vite into `web/dist`.
- `test/`: Node test-runner suites, the fake device (`fake-device.ts`) and
  the demo.

## Acknowledgements

Q2 Transfer is built with these open-source projects:

- [Svelte](https://svelte.dev) for the user interface
- [Vite](https://vite.dev) for building it
- [Lucide](https://lucide.dev) for the icons
- [Node.js](https://nodejs.org) for the local server

Album covers come from [MusicBrainz](https://musicbrainz.org) and the
[Cover Art Archive](https://coverartarchive.org), run by the MetaBrainz
Foundation and its community, and from Apple's iTunes Search API. The covers
themselves belong to their respective rights holders.

Working out the player's API was made easier by the fact that its built-in
page is based on Pierre-Olivier Latour's
[GCDWebServer](https://github.com/swisspol/GCDWebServer) uploader, which no code
here is taken from.

## Disclaimer

Q2 Transfer is an independent, unofficial project. It is not affiliated with,
authorized, endorsed, sponsored or supported by Shanling or any of its
subsidiaries or affiliates. "Shanling" and "Q2" are trademarks or registered
trademarks of their respective owners. They are used here only to describe the
device this software works with, and no endorsement is implied.

This project contains no Shanling firmware, software, code or artwork. It
talks to the player only through the Wi-Fi file transfer service the player
itself offers, as documented in [docs/API.md](docs/API.md), which was worked out
by observing that service.

Use it at your own risk. Rename, move and delete change the files on your
player's SD card, and the software is provided "as is", without warranty of
any kind (see [LICENSE](LICENSE)). Keep a backup of anything you can't replace.

## License

[MIT](LICENSE)
