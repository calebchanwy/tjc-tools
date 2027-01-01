# TJC Tools

Schedule and manage YouTube broadcasts with the desktop app, or use the
optional Google Sheets script to schedule services automatically.

## Automatic scheduling from Google Sheets

The script checks your sheet about every 15 minutes, even when your computer
is off. It schedules or updates a future service when **both the sermon title
and speaker are filled in**. This works for weekly services and special events.

- Tabs named by year, such as `2027` and `2028`, are picked up automatically
  for the current year and future years. The configured tab and older tabs
  with managed broadcasts are also checked.
- All tabs share one queue: the next managed service is public; later services
  are unlisted. A late service stays public until it goes live or you resolve
  it manually.
- The sermon title becomes the video title. The description comes from `A2`
  on that tab, with the speaker and hymns filled in.

### Before you start

You need edit access to the spreadsheet and access to the YouTube channel.
In the spreadsheet, check **File → Settings** and set the service time zone,
for example `Europe/London`.

Each year tab needs these columns: `Date`, `Time`, `Hymn(s)`, `Sermon Title`
and `Speaker`. Display dates as `DD/MM/YY` or `DD/MM/YYYY`, and times as
`HH:mm` or `h:mm am/pm`.

Put the default description in cell `A2` of each year tab, including separate
`Speaker:` and `Hymns:` lines:

```text
Speaker:
Hymns:

Your usual description goes here.
```

### Set up the script

1. Open a timetable tab, then choose **Extensions → Apps Script**. Keep the
   spreadsheet open; setup dialogs appear there.
2. In the Apps Script editor, click **+** next to **Files**, choose **Script**
   and copy in [Code.gs](apps-script/weekly-services/Code.gs). Don't overwrite
   existing scripts.
3. Next to **Services**, click **+** and add **YouTube Data API v3**.
   If you use a standard Google Cloud project, enable the API there too.
4. If the project already has an `oauthScopes` list in its manifest, add the
   missing scopes from [appsscript.json](apps-script/weekly-services/appsscript.json).
   Don't remove existing scopes or settings. To see the manifest, enable
   **Show "appsscript.json" manifest file in editor** in **Project Settings**.

For each step below, select the function in the editor's dropdown and click
**Run**. Approve Google's authorization prompts when asked.

1. Run `listWeeklySetupOptions`. Find your channel ID and reusable stream ID
   in the **Execution log**. Create a reusable stream in YouTube Studio first
   if none appears.
2. Paste the IDs between the quotes after `channelId:` and `streamId:` at the
   top of the script, then save. Use the stream **ID**, not its secret key.
3. Select the timetable tab in the spreadsheet and run
   `configureWeeklyServices`. Check the displayed stream and time zone.
4. Run `previewWeeklyServices`. Check the **Execution log** for the tabs,
   titles, descriptions, times, visibility and actions. Preview does not
   change YouTube. It may be empty if no future rows are ready.
5. Once the preview is correct, run `installWeeklySync` and confirm in the
   spreadsheet. The trigger runs under the account that installed it.

**The script is not active until these steps are completed.** It has been
tested with simulated responses, not a live YouTube account. Check the first
broadcasts in YouTube Studio.

### Important limitations and safety

- **Disable live chat manually in YouTube Studio.** The API cannot do this.
  The script also does not set a custom thumbnail or playlist.
- New broadcasts share one reusable stream, with auto-start and auto-stop
  enabled and no scheduled end time. A shared key can start the wrong
  broadcast; a brief feed interruption can stop it. Test carefully.
- Google's triggers, quotas or outages can delay updates. Monitor
  **Executions** and set failure notifications under **Triggers**.
- The script never deletes broadcasts. It stops on duplicate start times,
  conflicts, outside edits, missing or retimed rows, or a previously managed
  row becoming incomplete. Live and completed broadcasts are not changed.
- To stop automatic updates, the person who installed the trigger can run
  `stopWeeklySync`. This leaves existing broadcasts unchanged.
- If an operation's outcome is uncertain, check YouTube independently, then
  run `resolvePendingWeeklyService` with the key from the error. Only enter
  `NOT CREATED` after verifying that no broadcast was created. Preview again
  before resuming. Don't delete the script's properties; they help prevent
  duplicates. Restrict script editing to trusted people.

## Desktop app

### Start and sign in

Install Node.js 22.18 or later, then run:

```sh
cd tjc-tools
npm install
npm start
```

1. In Google Cloud, create a project and enable **YouTube Data API v3**.
2. Set up the OAuth consent screen. If the app is in testing, add your Google
   account as a test user.
3. Create an OAuth client of type **Desktop app** and download its JSON file.
4. In the app, open **Settings → Sign in with Google**, select the JSON file
   if prompted, and sign in to the intended channel in your browser.
5. Make sure the channel has a reusable stream key in YouTube Studio.

The app remembers your sign-in when secure storage is available; Linux needs
a system keyring. Google may ask you to sign in again. **Sign out** removes
the saved sign-in from this device but doesn't revoke Google permissions.
Never share or commit your client JSON or stream key. Don't use the app on
an untrusted computer.

### Schedule an event

1. Open **Scheduler** and enter the event details, default description, time
   zone, visibility, audience and reusable stream. Add a playlist or thumbnail
   if needed.
2. Add sessions manually or import a CSV or supported text-based PDF. Use a
   row's **Settings** to override its defaults.
3. Select **Review plan**. Check titles, descriptions, times, visibility,
   streams, playlists and thumbnails before confirming.
4. Keep the app open while it schedules. If it stops, review a new plan before
   resuming.

CSV format:

```csv
topic,start,end,speaker
Opening Ceremony,2027-01-03 11:15,2027-01-03 12:15,
Baptism,2027-01-04 13:30,2027-01-04 14:30,Pr. Enoch Hou
```

Times use the selected time zone; speaker is optional. Start times must be
unique and within the next three years. PDF import supports text-based
timetables with dates in columns and time ranges in rows, up to 20 pages and
8 MiB; always check the imported details. **Save event** and **Load event**
don't save images, so select thumbnails again after loading.

The app matches existing broadcasts by channel, title and start time and stops
on ambiguous matches. It does not retrieve existing thumbnails. Auto-start
with a shared stream key can start the wrong broadcast. The desktop app does
not stream video, automatically stop broadcasts or disable live chat.

If creation or playlist insertion has an uncertain outcome, check YouTube
before retrying. Confirm a broadcast was not created before using the retry
confirmation; don't rely on a temporarily missing result. Don't delete
progress files to bypass this check.

### Manage broadcasts

Open **Manage broadcasts** and select **Load broadcasts**. You can edit
titles, descriptions and visibility, or change times for eligible upcoming
broadcasts. Times here are UTC; an existing end time cannot be cleared.

To delete one or more broadcasts, select them, review the list and type
`DELETE`. **Deletion is permanent and may also delete the YouTube video.**
Bulk deletion stops on the first error; check YouTube before retrying an
uncertain deletion. Edits and deletions don't update saved event progress.

## Development

Run `npm run lint` and `npm test` for checks. Run `npm run package` to build
an installer or archive in `dist/`, or `npm run package:dir` for an unpacked
build. Builds are not signed or notarized by default.

Push a version tag matching `package.json` to publish a GitHub release; tags
containing a hyphen produce a prerelease. The interface follows the
[TJC identity guidelines](https://identity.tjc.org/); bundled fonts include
their SIL Open Font Licenses.
