# Streamtrace

A browser extension that remembers which parts of a live stream you've already watched on **YouTube**, **Twitch** and **Kick**. When you come back, even after the broadcast has ended, you can see at a glance what you missed.

Works in Chrome, Brave and other Chromium-based browsers, such as Edge, Opera and Vivaldi.

![The Streamtrace popup with the watch history](assets/images/about/watch-history.jpg)

## Features

- **Green markers on the player.** Parts you've watched turn green on the progress bar, both live and in the replay.
- **A panel below the stream.** It shows that the stream is being tracked, how much you've watched, and a timeline of the whole broadcast. This helps when the player has no full timeline of its own, such as on Twitch or in YouTube streams longer than about 12 hours.
- **Next unwatched part.** In a replay, one click jumps to the next part you haven't seen.
- **Watch history.** The popup lists every stream you watched live, with watched parts marked on the thumbnail.
- **Your choice of platforms.** Turn tracking on or off for each site, or pause it completely.
- **Private by design.** Your history is saved only on your computer. No account, no ads, no analytics. See the [privacy policy](PRIVACY.md).

Only streams you watch **live** are tracked. Ordinary videos, and replays of streams you never saw live, are ignored.


![The Streamtrace Live Stream Markers](assets/images/about/live-stream-markers.jpg)


## Installation

**[Install Streamtrace from the Chrome Web Store](https://chromewebstore.google.com/detail/oohmommpclpacjokgmhajhmfbcbbcnhf)**. It works with all of the browsers above.

### Manual installation

You can also install it from source (Chromium 111 or newer):

1. Download or clone this repository.
2. Open your browser's extensions page (`chrome://extensions` in Chrome, `brave://extensions` in Brave) and turn on **Developer mode**.
3. Click **Load unpacked** and select the folder that contains `manifest.json`.
4. Refresh any YouTube, Twitch or Kick tabs that are already open.

Step-by-step guides: [Chrome](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked) · [Edge](https://learn.microsoft.com/en-us/microsoft-edge/extensions/getting-started/extension-sideloading) · [Opera](https://help.opera.com/en/extensions/testing/) · [Vivaldi](https://help.vivaldi.com/desktop/appearance-customization/extensions/). In Brave, the steps are the same as in Chrome.

Your browser ties your saved history to the folder's location, so don't move or rename the folder after installing.

## Project structure

```
manifest.json
assets/
  icons/               extension icons
  images/              images used by the popup and this README
src/
  shared/utils.js      time ranges and formatting
  content/
    core.js            tracking, saving and the panel (shared by all sites)
    content.css        panel and player markers
    sites/
      youtube-page.js  reads the YouTube player (runs in the page context)
      youtube.js       YouTube adapter
      twitch.js        Twitch adapter
      kick.js          Kick adapter
  popup/               stream list, settings and About
```

Plain JavaScript, with no dependencies and no build step. After changing a file, click ↻ next to the extension on your browser's extensions page and refresh the site.

## How it works

Once a second, a site adapter reports the current stream and the playback position to `core.js`. Positions are stored as **seconds since the stream started**, so what you watch live lines up with the replay. A part is added only during continuous playback: pausing, buffering and seeking end it. Ads are skipped where they can be detected (see the limitations below).

| Site | Stream start | Position | Matching a replay to the live stream |
| --- | --- | --- | --- |
| YouTube | player data | player time | same video ID |
| Twitch | uptime counter on the page | current time minus the start | channel and start time from preview URLs |
| Kick | structured data on the page | player slider | channel and start time from the video ID |

Twitch and Kick are read from the page only; the extension doesn't call their APIs.

## Known limitations

- Only viewing in the same browser profile counts, not on your phone or TV.
- If the creator trims the replay, saved parts may shift.
- YouTube: if the broadcast had gaps of more than 2 minutes in total, the timeline shows no clock times.
- Twitch: after using Stream Rewind (for subscribers), the extension still assumes you're at the live edge.
- Twitch: ad detection has not been verified on a real ad yet.
- Kick: ads are not detected, so an ad may count as a watched part.
- The sites change their interfaces from time to time, which can break the extension until it's updated.

## Trademarks

Streamtrace is an independent project. It is not affiliated with or endorsed by YouTube, Twitch or Kick. Their names and logos belong to their respective owners.

## License

Streamtrace is released under the [MIT License](LICENSE).
