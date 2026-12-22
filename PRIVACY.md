# Privacy Policy

Last updated: 22 December 2026

Streamtrace remembers which parts of live streams you've watched on YouTube, Twitch and Kick. To do that, it handles some information about your viewing. All of it is saved only on your computer. Streamtrace has no server, no account, no ads and no analytics, and its developer never receives your data.

## What Streamtrace handles

While you watch a live stream, or return to its replay, the extension reads these from the page and saves them in your browser profile (`chrome.storage.local`):

- the stream: its title, channel, address details, and start and end time;
- your viewing: which parts you watched and when you visited the stream;
- images: the address of the channel's avatar, and a thumbnail. For Twitch and Kick, the thumbnail can be a single frame from the player;
- your Streamtrace settings.

Streams you never watched live, and ordinary videos, are not saved. Streamtrace doesn't run on any other websites.

## How it is used

Only to show you what you've watched: the green markers on the player, the panel below the stream, and the list in the popup. It is never used for advertising, profiling or any other purpose.

## Sharing

Your data is not sold, shared or sent to the developer or any third party.

To show images and stream times, your browser makes these requests over HTTPS:

- the popup loads thumbnails and channel avatars from the image servers of YouTube, Twitch and Kick. As with any image on the web, those services can see the request, including your IP address and which image was loaded;
- if the YouTube player doesn't report when a stream started or ended, the extension loads that video's own YouTube page to find out.

## Keeping and deleting your data

Your history stays until you delete it:

- one stream: the **⋮** menu next to it in the popup;
- everything: **Delete all watch history** in Settings;
- everything, including settings: uninstall the extension.

You can also pause tracking, or turn it off for a single site, in Settings.

## Permissions

- `storage` and `unlimitedStorage`: to save your history, thumbnails and settings on your computer.
- Access to `www.youtube.com`, `www.twitch.tv` and `kick.com`: to read the playback position and stream details, and to show the markers and the panel.

## Limited Use

Streamtrace's use of information complies with the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including the Limited Use requirements.

## Changes and contact

Any changes to this policy will be published in this file. If you have a question, open an issue in this repository. Issues are public, so please don't include personal information.
