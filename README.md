# TJC Tools

[![Lint](https://github.com/calebchanwy/tjc-tools/actions/workflows/lint.yml/badge.svg)](https://github.com/calebchanwy/tjc-tools/actions/workflows/lint.yml)
[![Test](https://github.com/calebchanwy/tjc-tools/actions/workflows/test.yml/badge.svg)](https://github.com/calebchanwy/tjc-tools/actions/workflows/test.yml)
[![Build](https://github.com/calebchanwy/tjc-tools/actions/workflows/build.yml/badge.svg)](https://github.com/calebchanwy/tjc-tools/actions/workflows/build.yml)
[![Release](https://github.com/calebchanwy/tjc-tools/actions/workflows/release.yml/badge.svg)](https://github.com/calebchanwy/tjc-tools/actions/workflows/release.yml)

A desktop app to schedule and manage YouTube broadcasts, plus an optional
[Google Sheets automation](#automate-weekly-services-with-google-sheets) for
weekly services.

## Start

Install Node.js 22.18 or later. In a terminal, run:

```sh
cd tjc-tools
npm install
npm start
```

Open **Settings** to connect YouTube, then choose **Scheduler** or **Manage
broadcasts**. The app runs a private local server; don't use it on an
untrusted computer.

## Connect YouTube

1. In Google Cloud, create a project and enable **YouTube Data API v3**.
2. Set up the OAuth consent screen. If the app is in testing, add your Google
   account as a test user.
3. Create an OAuth client of type **Desktop app** and download its JSON file.
4. In the app, open **Settings → Sign in with Google** and select the JSON
   file if prompted. In your browser, sign in to the intended YouTube channel.
5. In YouTube Studio, make sure the channel has a reusable stream key.

The app remembers the JSON file's location and, when secure storage is
available, your sign-in. If the file moves, use **Google app setup** to select
it again. If secure storage is unavailable, sign-in lasts only until the app
closes; Linux requires a system keyring. Google may also require you to sign
in again. **Sign out** removes the saved sign-in from this device but does not
revoke Google permissions. Never share or commit the client JSON or stream key.

If sign-in fails, check your network's proxy and trusted certificates.

## Prepare an event

1. Open **Scheduler**. Enter the event details, default description, time zone,
   visibility, audience and reusable stream. Optionally select a playlist and
   thumbnail.
2. Add sessions manually or import a CSV or supported PDF.
3. Use a row's **Settings** to override its defaults.
4. Select **Review plan**. Check the titles, descriptions, times, visibility,
   streams, playlists and thumbnails before confirming.
5. Keep the app open while it schedules. If it stops, review a new plan before
   resuming.

For CSV import, use this format:

```csv
topic,start,end,speaker
Opening Ceremony,2027-01-03 11:15,2027-01-03 12:15,
Baptism,2027-01-04 13:30,2027-01-04 14:30,Pr. Enoch Hou
```

Times use the selected time zone. The speaker is optional. Sessions must have
different start times and be in the next three years. Topics are numbered in
time order; a supplied speaker is added to the default description. A custom
row description replaces both.

PDF import supports text-based timetables with dates in columns and time ranges
in rows, up to 20 pages and 8 MiB. It does not support scans. Check every
imported date, time and topic against the original before selecting rows.

**Save event** and **Load event** save and restore the form, but not images;
select thumbnails again after loading. CSV import replaces the current rows.
An example is available at [examples/amtc-2027.csv](examples/amtc-2027.csv).

The review matches existing broadcasts by channel, title and start time. It
stops on ambiguous matches; it does not fetch existing thumbnails. Editing the
form requires a new review. Existing broadcasts keep their auto-start setting;
new broadcasts use the selected setting and have auto-stop disabled.

**Important:** Auto-start with a shared stream key can start the wrong
broadcast. The desktop app does not stream video, stop broadcasts
automatically, or disable live chat; disable chat in YouTube Studio.

If a creation or playlist addition has an uncertain outcome, check YouTube
before retrying. Confirm a broadcast was not created before using the retry
confirmation; don't rely on a temporarily missing API result. For a playlist
addition, verify whether the video is already in the playlist. Do not delete
progress files to bypass this check. Progress is local to this computer;
changing the event name, title or times creates a different progress identity.
If a lock remains after interruption, confirm no scheduler is running before
removing it. Old one-off scheduler progress cannot be imported; keep those files.

## Manage existing broadcasts

Open **Manage broadcasts** and select **Load broadcasts**. You can edit
titles, descriptions and visibility, or change the times of eligible upcoming
broadcasts. Times here are UTC; an existing end time cannot be cleared.

To delete one or more broadcasts, select them, review the list and type
`DELETE`. **Deletion is permanent and may also delete the YouTube video.**
Bulk deletion stops on the first error; check YouTube before retrying an
uncertain deletion. Refresh if the app reports a broadcast has changed.
Edits and deletions do not update saved event progress, so review affected
events again before scheduling.

## Automate weekly services with Google Sheets

This optional script runs in Google, separately from the desktop app. It
checks the configured tab and year-named tabs such as `2027` and `2028` about
every 15 minutes, even when your computer is off. New current or future year
tabs are picked up automatically. Older tabs are checked only if they were
configured or contain a previously managed broadcast.

When a future row has both a sermon title and speaker, the script schedules
or updates a broadcast. It uses the sermon title for the video and the
description in cell `A2`, filling in the speaker and hymns. Special events
use the same rule, even when they are not on a regular service day. All tabs
share one queue: the next managed service is public and later ones are
unlisted. If a service is late, it stays public until it goes live or you
resolve it manually.

**Before using it:**

- **Live chat must still be disabled in YouTube Studio.** The API cannot
  disable it. The script does not set a custom thumbnail or playlist.
- New broadcasts share one reusable stream and have auto-start and auto-stop
  enabled, with no scheduled end time. A shared key can start the wrong
  broadcast; a brief feed interruption can stop it. Test carefully.
- Google's triggers, quotas and outages can delay or stop updates. Monitor
  **Executions** and set up failure notifications under **Triggers**.

### 1. Prepare the sheet

Use an account that can edit the sheet and manage the YouTube channel. In
**File → Settings**, set the time zone to the service time zone, such as
`Europe/London`.

Each year tab must have these column headings: `Date`, `Time`, `Hymn(s)`,
`Sermon Title` and `Speaker`. Display dates as `DD/MM/YY` or `DD/MM/YYYY`,
and times as `HH:mm` or `h:mm am/pm`. Invalid or ambiguous times stop the sync.
Non-year tabs are ignored unless they were the originally configured tab.

Put the default description in cell `A2` of each year tab, with separate
`Speaker:` and `Hymns:` lines. For example:

```text
Speaker:
Hymns:

Your usual description goes here.
```

### 2. Add the script

1. Open the timetable tab. Choose **Extensions → Apps Script**, and keep the
   spreadsheet open while setting up.
2. In the Apps Script editor, add a new script file and copy in the contents
   of [Code.gs](apps-script/weekly-services/Code.gs). Don't overwrite existing
   scripts.
3. Next to **Services**, click **+**, add **YouTube Data API v3**, and save.
   If the script uses a standard Google Cloud project, enable YouTube Data
   API v3 in that project too.
4. If the project already specifies `oauthScopes` in its manifest, add the
   missing scopes from [appsscript.json](apps-script/weekly-services/appsscript.json)
   without removing existing scopes or settings. To find the manifest, turn on
   **Show "appsscript.json" manifest file in editor** in **Project Settings**.

### 3. Connect and preview

For each function below, select its name in the Apps Script editor's function
dropdown and click **Run**. Approve Google's authorization prompts when
asked. Setup dialogs appear in the spreadsheet.

1. Run `listWeeklySetupOptions`. In the **Execution log**, find the intended
   channel ID and reusable stream ID. If no reusable stream appears, create
   one in YouTube Studio first.
2. At the top of the script, paste those IDs between the quotes after
   `channelId:` and `streamId:`, then save. Use the stream **ID**, not the
   secret stream key.
3. Select a timetable tab in the spreadsheet, then run
   `configureWeeklyServices`. Check the displayed stream and time zone.
4. Run `previewWeeklyServices`. In the **Execution log**, check the list of
   tabs and each title, description, time, visibility and proposed action.
   Preview changes nothing on YouTube. New rows without both a title and
   speaker are skipped; an empty preview is expected if none are ready. A
   previously managed row becoming incomplete stops the sync instead.
5. Once the preview is correct, run `installWeeklySync` and confirm in the
   spreadsheet. The trigger runs under the account that installed it.

The script has only been tested with simulated YouTube responses, not a live
account. Check the first broadcasts in YouTube Studio.

### Upgrading from the single-tab script

1. Run `stopWeeklySync` as the person who installed the trigger. Keep the
   script's properties and note the channel and stream IDs in `SETTINGS`.
2. Replace the old script contents with the new
   [Code.gs](apps-script/weekly-services/Code.gs), restore the IDs and save.
3. Select the original configured tab, run `configureWeeklyServices`, and
   preview all actions with `previewWeeklyServices`.
4. Once the preview is correct, run `installWeeklySync` again.

Until year tabs are enabled, an existing trigger continues to use the original
tab. Stopping it before configuration prevents new tabs from being scheduled
before you have reviewed them.

### Stop or fix the automation

To stop automatic updates, the person who installed the trigger can run
`stopWeeklySync`. Existing broadcasts are left unchanged.

The script never deletes broadcasts. It only adopts an existing upcoming
broadcast if exactly one has the same title and start time. Duplicate start
times across tabs stop the sync, as do external changes, removed or retimed
rows, or an incomplete previously managed row. Check **Executions** and review the sheet and YouTube
before resuming. Live and completed broadcasts are not changed.

If an error says an operation is uncertain, check YouTube independently,
then run `resolvePendingWeeklyService` and enter the key from the error.
Only enter `NOT CREATED` after verifying no broadcast was created. Preview
again before resuming; don't delete the script's properties, which protect
against duplicates. Limit script-project editing access to trusted people.

## Thumbnail and rate limits

In the desktop scheduler, select **Defer thumbnail uploads** to schedule
first. To upload later, select the image again, clear that option and review a
new plan. Selected PNG and JPEG files can total at most 10 MiB per review.
The app cannot identify matching thumbnails uploaded by other tools.

YouTube can rate-limit broadcast creation and thumbnail uploads. If that
happens, wait until YouTube permits another attempt.

## Tests

```sh
npm run lint
npm test
```

Tests use simulated YouTube responses and never create broadcasts.

## Build and release

Run `npm run package` to build an installer or archive in `dist/`, or
`npm run package:dir` for an unpacked local build. Builds are not signed or
notarized by default. The interface follows the
[TJC identity guidelines](https://identity.tjc.org/); bundled fonts include
their SIL Open Font Licenses.

Push a tag matching the version in `package.json` (for example `v1.0.0`) to
run checks, build for macOS, Windows and Linux, and publish a GitHub release.
Tags containing a hyphen produce a prerelease.
