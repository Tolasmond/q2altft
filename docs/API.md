# Shanling Q2 file transfer API

> Unofficial notes, not affiliated with or endorsed by Shanling. Gathered by
> observing the player's own Wi-Fi transfer service; no Shanling code is included
> in this project.

Reverse-engineered from a Shanling Q2 (firmware with web UI dated 2026-03/2026-04),
by reading the stock web UI (`/js/index.js`) and probing the endpoints directly.
The web UI is a trimmed-down fork of GCDWebUploader; the backend is a set of CGI
programs served by `thttpd/2.29`.

Base URL: `http://<player-ip>:8888` (shown on the player when Wi-Fi transfer is on).

## Endpoints

The device's `/cgi-bin/` directory listing shows exactly five programs:
`list`, `download`, `upload`, `create`, `delete`. They are mapped to the paths below.
Every file path must be under `/mnt/mmc/` (the microSD card).

### `GET /list?path=<folder>`

Returns a JSON array of entries. All numbers are **strings**.

```json
[
  {"path": "/mnt/mmc/Some Artist/", "name": "Some Artist", "ctime": "1700000000"},
  {"path": "/mnt/mmc/Some Artist/Some Album/Folder.jpg", "name": "Folder.jpg",
   "ctime": "1700000123", "size": "53354"}
]
```

- Folders have no `size` and their `path` ends with `/`.
- `ctime` is a Unix timestamp in seconds.
- A trailing slash on `path` is optional.
- Order is the filesystem order (the stock UI sorts by `ctime`, newest first).
- Hidden entries (for example the player's `.sldp/` artwork cache) are included.

### `GET /download?path=<file>`

Streams the file with `Content-Type: application/octet-stream`,
`Content-Disposition: attachment; filename="…"` and `Content-Length`.
`Range` requests are **ignored**: you always get `200` with the whole file.
Measured throughput was about 6.7 MB/s.

### `POST /upload` (multipart/form-data)

Fields: `path` (destination folder) and `files[]` (the file).
The response is `200` with an empty `text/html` body, **whatever happens**.

### `POST /create` (`application/x-www-form-urlencoded`)

Field: `path` (the new folder). Returns `{}`.

### `POST /delete` (`application/x-www-form-urlencoded`)

Field: `path` (a file or folder, with or without a trailing slash). Returns `{}`.
Folders are deleted **recursively**.

## Quirks and pitfalls

| # | Behaviour | Consequence |
|---|-----------|-------------|
| 1 | There is **no move or rename**. `/move` returns `404` (the stock UI's click-to-rename silently fails). | Rename has to be emulated as download, re-upload under the new name, verify, then delete. |
| 2 | Errors are not reported as errors. Missing paths, paths outside `/mnt/mmc/`, listing `/mnt/` itself, creating a folder that already exists, or deleting a missing path all make the CGI **close the connection with an empty reply**. | Treat "empty reply" as "refused/not found" and check state yourself. |
| 3 | Only the **first** file of a multi-file upload request is saved. | Upload one file per request. |
| 4 | The upload destination is built as `path + filename` by string concatenation. Without a trailing slash, `path=/mnt/mmc/foo` + `bar.mp3` creates `/mnt/mmc/foobar.mp3`. | Always send a trailing slash. |
| 5 | Uploading into a folder that does not exist silently discards the file (still `200`). `create` does not create missing parents. | Create every missing folder, one level at a time, before uploading. |
| 6 | Uploads with an unsupported extension are silently discarded (still `200`). The device's actual filter does not exactly match the list the stock UI shows: `.opus` is accepted, `.wv`/`.mka`/`.m4b`/`.txt`/`.nfo`/`.webp` are rejected. | Validate extensions before uploading and verify afterwards. |
| 7 | Uploads **silently overwrite** existing files. | Check for conflicts before uploading. |
| 8 | The upload **filename is URL-decoded** by the device (`+` becomes a space, `%20` becomes a space, `100% done` becomes mangled). The `path` field is *not* decoded. | Percent-encode the filename (`encodeURIComponent`), send the path raw. UTF-8 names round-trip correctly this way. |
| 9 | No CORS headers; `OPTIONS` returns `501`. | Browsers cannot call the API from any other origin, so a local proxy is required. |
| 10 | No authentication at all. | Anyone on the same network can read, upload and delete. |
| 11 | No endpoint reports free space or device information. | Free space cannot be shown. |

Concurrent read requests (several `list` calls at once) are handled fine.

## Album art

Checked on a real Q2 (December 2026): a `Folder.jpg` in an album's folder is
shown as that album's cover. The test image was a 500 × 500 baseline JPEG of
61 KB, in an album whose tracks have no embedded art. The player keeps its own
artwork cache in the hidden `/mnt/mmc/.sldp/` folder.

## Supported file types (from the stock UI)

Audio: ISO, DFF, DSF, APE, FLAC, AIF, AIFF, WAV, M4A, AAC, MP2, AC3, DTS, MP3, OGG, WMA,
CUE, M3U, M3U8. Images: PNG, JPG, JPEG. Lyrics: LRC. Firmware: BIN.
