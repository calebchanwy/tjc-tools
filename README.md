# TJC Tools

[![Lint](https://github.com/calebchanwy/tjc-tools/actions/workflows/lint.yml/badge.svg)](https://github.com/calebchanwy/tjc-tools/actions/workflows/lint.yml)
[![Test](https://github.com/calebchanwy/tjc-tools/actions/workflows/test.yml/badge.svg)](https://github.com/calebchanwy/tjc-tools/actions/workflows/test.yml)
[![Build](https://github.com/calebchanwy/tjc-tools/actions/workflows/build.yml/badge.svg)](https://github.com/calebchanwy/tjc-tools/actions/workflows/build.yml)
[![Release](https://github.com/calebchanwy/tjc-tools/actions/workflows/release.yml/badge.svg)](https://github.com/calebchanwy/tjc-tools/actions/workflows/release.yml)

A desktop workspace for TJC tools. The YouTube scheduler lets you enter sessions
or import a CSV or supported PDF timetable, review proposed changes, and create, update or manage broadcasts
using the YouTube API.

## Start

Install Node.js 22.18 or later, then run from the project directory:

```sh
cd tjc-tools
npm install
npm start
```

Choose **Scheduler** or **Manage broadcasts** from the tools overview. Connect
YouTube in **Settings**. Google sign-in opens in your usual browser; return to
the app after signing in. The app uses a private local
server for its interface. Don't use it on an untrusted computer.

To build a distributable for your current operating system:

```sh
npm run package
```

Installers or archives are placed in `dist/`. macOS builds are not signed or
notarized by default; distributing them to other users requires an Apple
Developer identity and notarization. Windows and Linux packages likewise need
platform-appropriate signing or distribution setup. To build an unpacked app
for local testing instead, run `npm run package:dir`.

## Connect YouTube

1. Create a Google Cloud project and enable **YouTube Data API v3**.
2. Configure the OAuth consent screen. If the app is in testing, add the Google
   account you will use as a test user.
3. Create an OAuth client of type **Desktop app** and download its JSON file.
4. Open **Settings** and select **Sign in with Google**. If prompted on first use, choose the
   downloaded client file. Sign in as the owner of the intended YouTube
   channel in your browser, then return to the app.

The app remembers the file's location, so you don't need to select it again.
If you move or replace it, select **Google app setup** to choose another file.
The installed app needs this one-time configuration on each computer; it does
not include a shared Google client.

The app sends credentials and authorization requests to Google over HTTPS.
The desktop app uses Electron's system-aware network stack, including its
certificate and proxy settings. If sign-in still fails, check your network's
proxy and trusted certificates; certificate verification remains enabled.
It stores the client file path in `~/.tjc-tools/oauth-client-path.json` but
does not copy the client credentials. Access tokens are held in memory. The
desktop app saves a Google refresh token encrypted using the operating system's
credential storage, so it can restore sign-in and renew access. Sign in once
again after updating from a version that did not remember sign-ins. If secure
storage is unavailable, the app warns you and keeps the sign-in only until it
closes. On Linux, an available system keyring is required; the insecure
`basic_text` backend is not used. macOS may ask for Keychain access, especially
when using unsigned builds. Google can expire or revoke refresh tokens (including
tokens for apps in testing), requiring sign-in again.

Use **Sign out** in Settings to remove the saved sign-in from this device. This
does not revoke the app's Google permissions; manage those in your Google
Account. Do not commit the client JSON or share it.
Your channel must have a reusable stream key configured in YouTube Studio.
The app lists stream names and IDs, not secret stream keys.

The interface uses the theme colours and typefaces from the
[TJC identity guidelines](https://identity.tjc.org/). The bundled Source Sans
Pro and Playfair Display fonts include their SIL Open Font Licenses.

## Prepare an event

Enter an event name, default description, IANA time zone, visibility, category,
audience, reusable stream and optionally a playlist and thumbnail. Add sessions
directly, or import a CSV with this header:

```csv
topic,start,end,speaker
Opening Ceremony,2027-01-03 11:15,2027-01-03 12:15,
Baptism,2027-01-04 13:30,2027-01-04 14:30,Pr. Enoch Hou
```

Dates are local to the selected time zone; use `YYYY-MM-DD HH:mm` (or
`YYYY-MM-DDTHH:mm`). `speaker` is optional. CSV supports quoted fields, including
commas and escaped quotes. The app rejects invalid or ambiguous clock-change
times instead of guessing. Each topic is numbered independently, in time order:
`Event - Baptism (1)`, `Event - Baptism (2)`, and so on. The speaker is
appended to the default description only when provided. Sessions must start in
the future but no more than three years away, and two sessions cannot have the
same start time.

For a text-based PDF with dates in columns and time ranges in rows, use **Import
PDF**. Enter the year first if the document has no unambiguous year. Extraction
runs locally and presents unchecked candidates, including non-broadcast entries.
Select the entries you want, then explicitly replace the current rows. Verify
every date, time and topic against the original; merged cells, overnight or
cross-year dates, and column-specific times can be wrong or missing. Names and
topics are not inferred. Scanned PDFs and other layouts are not supported;
use CSV or enter sessions manually instead. PDF files are limited to 8 MiB and
20 pages.

Use each row's **Settings** button to override the title, description,
visibility, category, audience, stream, playlist, auto-start, thumbnail source
and upload deferral. A custom description replaces both the default and any
speaker line. Choosing no playlist does not remove existing playlist
memberships. Overrides not selected continue to use event defaults.

Use **Save event** to save the settings, overrides and rows as JSON; **Load
event** restores them. This file does not include credentials or images. Select
default and custom thumbnails again after loading. CSV import replaces the
current rows.

The original timetable is available as [examples/amtc-2027.csv](examples/amtc-2027.csv).
For the existing AMTC broadcasts use event name `AMTC 2027`, time zone
`Europe/London`, description `Africa Ministry Training Course 2027`, and the
correct channel and playlist. If you want the earlier auto-start behaviour
for new broadcasts, enable it explicitly and review the shared-key warning.
Review the plan before confirming; it will identify existing broadcasts by
title and start time.
The desktop app does not import progress files from the retired one-off
scheduler; it checks YouTube for existing broadcasts. Keep any old progress file.

## Review, schedule and resume

**Review plan** checks the account, selected reusable streams and playlists,
then shows each session as Create or Update with its resolved title,
description, local and UTC times, settings, playlist action and selected
thumbnail/upload status. The current YouTube thumbnail is not retrieved for
updates. Confirmation is required before changes; changing the form invalidates
the review. Matching uses the channel, title and start time; ambiguous matches
stop the process. Existing broadcasts get their title, description, category,
audience, visibility, scheduled end time and chosen stream updated. Existing
auto-start settings are preserved. New broadcasts use the selected auto-start
setting, with auto-stop disabled.

Be careful with auto-start and a shared stream key: YouTube may start an
unexpected broadcast. The app does not stream video, automatically stop
broadcasts, or disable live chat. Disable live chat separately in YouTube
Studio.

Progress is saved in `~/.tjc-tools/progress/`, without credentials or stream
keys. If an operation fails, the app stops and reports the error. Review a new
plan to resume; completed broadcasts are matched rather than recreated.
Keep the app open while scheduling. It warns before quitting during an
operation; forcing it to quit can leave a request's outcome uncertain.
For an uncertain creation or playlist insertion, the app stops rather than
risk a duplicate. If a creation was interrupted and you independently verify
that the broadcast was not created, check the confirmation box and review
again. Don't rely only on a temporarily missing API result. For an uncertain
playlist insertion, verify the video is present in the selected playlist
before retrying. Do not simply delete progress files. A lock file prevents simultaneous runs for
the same event. If interrupted, check that no scheduler is running before
removing a stale lock.

The event name and session titles, start and end times identify saved progress.
Changing those creates a different progress identity, so check existing
broadcasts carefully before confirming. Progress is local to this computer.

## Manage existing broadcasts

Open **Manage broadcasts**, connect the intended channel and select **Load
broadcasts**. The list includes broadcasts created outside this app. You can
edit a broadcast's title, description and visibility, or change the start and
end of an eligible upcoming broadcast. Times in this editor are UTC; an existing
end time cannot be cleared there. YouTube may reject changes depending on the
broadcast's state.

Delete requires typing `DELETE`. Deletion is permanent and may remove the
associated YouTube video; check the broadcast carefully, especially if it is
live or already completed. To delete several broadcasts, select them (or use
**Select all**), choose **Delete selected**, and review the list before typing
`DELETE`. Deletions run sequentially and stop on the first error; confirmed
deletions remain deleted. If an outcome is uncertain, check YouTube before
retrying. The app checks whether each broadcast changed since it was loaded
before editing or deleting it. Refresh the list if asked.
Changes or deletions do not update saved event progress. Review any affected
event again before scheduling; the app may stop if saved progress no longer
matches YouTube.

## Thumbnail and rate limits

Thumbnail uploads can be deferred while broadcasts are scheduled. To upload
later, select the image again, clear **Defer thumbnail uploads** and review a
new plan. Previously uploaded thumbnails recorded by this app are not uploaded
again unless the image changes. Thumbnails uploaded by other tools cannot be
identified as the same image, so review any additional uploads.
Selected PNG or JPEG files can total at most 10 MiB per review, including the
default and each custom session image.

YouTube can rate-limit either broadcast creation or thumbnail uploads.
Rate-limit errors stop the job; retry only after YouTube permits it. The API
does not expose Studio's **Reuse settings** feature for reusing a thumbnail,
and live chat cannot be disabled through the documented broadcast API.

## Tests

```sh
npm run lint
npm test
```

Tests use simulated YouTube responses and never create broadcasts.

## Releases

Push a tag matching the version in `package.json` (for example `v1.0.0`) to
run lint and tests, package macOS, Windows and Linux builds, and publish a
GitHub release. Tags containing a hyphen produce a prerelease. The workflow
does not sign or notarize the builds; configure platform signing separately
before distributing them where trusted installers are required.
