# ScribbleSplatter Chromebook PWA

This is a separate browser/PWA version of ScribbleSplatter for ChromeOS.

## Run locally

From the repo root:

```powershell
cd chromebook
python -m http.server 4173
```

Then open:

```text
http://localhost:4173
```

## Chromebook install

For normal use on a Chromebook, host this folder on an HTTPS static host such as GitHub Pages, Netlify, Cloudflare Pages, or any small web server with TLS. Chrome can then install it as an app from the address bar.

The app stores settings and the last 50 session records in the browser's `localStorage` on that device.

## Included behavior

- Timed writing sessions with word-count goals.
- Scribble mode for safe pressure.
- Splatter mode deletes idle words after the selected grace window.
- Post-session Session Stats, Historical Stats, and Record Summary.
- Dedicated Historical Stats page with clear/delete record controls.
- Offline caching via service worker after first load.
