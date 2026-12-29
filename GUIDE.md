# How to use SMM

Open `SMM.exe` from the extracted Windows x64 package. SMM includes Node.js and SQLite and opens its dashboard in a Microsoft Edge app window when Edge is installed. A browser window can also use `http://127.0.0.1:43961/` while SMM is running. Your workspaces, clips, and database live under `%LOCALAPPDATA%\SMM`. Sign-ins live in Microsoft Edge profiles in the `browser` folder there, one for each workspace. X and a second account on the same platform get their own.

1. In **Workspaces**, add the account using its exact handle or Page name, and choose how it signs in. Then press **Sign in to all**. SMM opens Google or Facebook in a Microsoft Edge window. Sign in there yourself and close the window. SMM then shows each account that still needs a step, and moves on when its own check finds the sign-in. You can skip an account or stop. For one account, **Open sign-in** shows the platform's page inside SMM. Sign in and press **Done**. SMM then checks which account is signed in and updates the status. It checks again when it starts, every six hours, and before it prepares a post. If a platform refuses the sign-in there, choose **Separate window**. X always uses one. SMM cannot read the account name on Facebook, X, and sometimes Instagram, and says so. **Browser** in the top bar opens the same browsers at any time, with a tab for each account of the workspace. **Full** covers the page, and choosing a page in the menu brings that page back. **Split** keeps the page beside the browser, and dragging the line between them changes the sizes. An account's browser closes when you press **Done**, or after an hour out of sight. **Use this workspace** can switch windows or open another window with its own workspace selection.
2. In **Workspaces**, open each account's **Posting profile** and answer its questions once: country, language, and for YouTube the audience and category, for X whether the account has Premium. SMM saves the answers and reuses them for every post.
3. In **Settings & backup**, check the workspace time zone, which starts as your PC's, and enter each platform's preferred time. **Usual answers** can fill in the AI and promotional questions for new templates. Import media, then open a video in **Templates**.
   - **1. Template** holds what the platforms share: title, caption, hashtags, date, cover, filming location, realistic AI content, and promotion.
   - **2. Platforms** has a card for each account. It starts from the template, counts the final text against that platform's limit, and shows **Ready** or **Needs fixing**. Change only the fields that should differ. The others keep following the template.
   - To prepare multiple clips, select them in **Media library** and choose **Apply defaults**.
4. In **Review & approve**, expand each template to see the final text and settings for every platform, and any changes. SMM blocks approval while an answer is missing or a documented limit is exceeded. Reported limits show as notes. Approve the selected templates to add them to **Planner**. Planner offers the next five or ten videos in one list or in platform timelines.
5. In **Planner**, open a delivery's details and choose **Prepare in Studio**. The local runner stages the approved files and opens Studio in the account's browser inside SMM, or in a separate Edge window for X. When the page asks for a file, choose the approved video. Use the copy buttons for the staged paths and approved text, and set the listed choices in Studio. Check the account in Studio and record the confirmed result in SMM. If the result is uncertain, verify it in Studio before retrying.
6. Add other cities in **Calendar** to display the same scheduled instant in local times. The **Last 12 hours** dashboard card opens **Analytics** for signed-in accounts, with filters to compare or isolate each platform. Use **Refresh now** to open the platform's analytics. Record the observed counts in SMM or import cumulative snapshots.

Create an SMM backup before moving PCs. It includes media and records. Sign in again on the new PC.

Closing the window leaves SMM running in the background, so it can keep checking the sign-ins. To stop it, end **Node.js JavaScript Runtime** in Task Manager or restart the PC.

Use **Delete workspace** to remove its local SMM data. Keep at least one workspace. You can also delete unused accounts or media, templates without confirmed or unresolved deliveries, and individual saved analytics snapshots. In Planner, **Remove from Planner** cancels one unsubmitted delivery. Existing Studio posts, schedules, and backups are managed separately.

## Use SMM with an AI agent

Open `SMM.exe` and point an agent's browser on the same PC to `http://127.0.0.1:43961/`. An agent with local HTTP tools can read `/api/state?workspace=my-workspace`. App writes go through the local API and require the `X-SMM: 1` header. Give access only to agents you trust with app changes. SMM does not enforce separate per-agent roles.

To set up the platform cards for a video, an agent should:

1. Read the workspace state. Each account's `profile` holds its country, language, writing notes, and default settings.
2. Ask the owner only for answers that are missing, then save them with `account.profile` so they are not asked again. Send only the fields that change.
3. Save the cards with `template.save`. Send the saved template back with its current `revision`, `ready: false`, and the changed cards.
   - `destinations` replaces the whole list. Send every saved entry, because a missing one removes that card.
   - Start each entry from the saved one, so its `mode`, `scheduledAt`, cover, and `settings` stay. `mode` is required: `schedule` or `now`.
   - An entry can carry its own `title`, `caption`, `hashtags`, `tags`, `visibility`, and `settings`. Leave a field out to keep following the template.
   - If SMM answers that the template changed in another window, read it again and reapply the change.
4. Leave approval to the owner.

SMM checks sign-ins by itself. An agent can read `sessionStatus` for each account, `signIns` for open browsers and messages, and `logins` for the main logins that each account's browser has, or POST to `/api/runner` with `action: "check"` and the `accountId` for a fresh check. Never ask the owner to state the status, and never type a password.

Limits, setting names, and accepted values are in [platform-rules.js](public/platform-rules.js). Use the country and language names listed in [places.js](public/places.js).

An agent outside your PC needs an authorized local bridge or computer-access tool. The built-in runner handles staging and opens Studio without AI. An AI agent operating the browser uses its own service's usage allowance.
