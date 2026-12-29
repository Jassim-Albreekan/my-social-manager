# SMM, a social media manager your AI can run

You sign in to your accounts once. Then you tell your AI what to post, and it works inside SMM on your own PC, with the access you have. SMM has no AI inside. You bring your own agent, such as Claude Code.

> **Very early version.** Nobody has published a real post through SMM yet. Expect bugs, and try it on an account you can afford to lose.

![Platform cards in SMM: the YouTube card has its own title and caption, and the TikTok card follows the template](docs/screenshots/3-platforms.png)

## The problem

Most tools post through each platform's API. That means a developer app for every platform, access requests, and only the features the API offers. Then you fill in the same post again for each account.

## The idea

1. **Sign in, and the AI takes over.** SMM uses the platform's own website in a browser on your PC, so there is no developer app and no API key. What you can do on the site is what the AI has to work with.
2. **Pay for the AI once per task.** The first time, the AI works out the steps and writes them down as a guide. After that, Playwright follows the guide without using those credits again. *This part is not built yet.*
3. **One template for every platform.** You fill in what they share: video, title, caption, hashtags, date. The AI fills in what differs, such as the YouTube category or a shorter caption for X. If it doesn't know something, it asks you once and SMM saves the answer.

## What works today

| | |
|---|---|
| Sign in to TikTok, YouTube, Instagram, Facebook and X, and stay signed in | Works |
| SMM checks by itself which accounts are signed in | Works |
| One template, with a card for each account and its limits checked | Works |
| An AI agent on your PC fills in the cards through SMM's local API | Works |
| SMM asks you to approve each post before it goes further | Works |
| SMM opens the platform's upload page and gives you the files and text to put in it | Works, not tried with a real post |
| Posting without you or an AI agent finishing it on the platform's page | Not built |
| AI-written guides that Playwright repeats | Not built |

It also has a planner, a calendar, backups, and analytics that you enter or import.

## Screenshots

The accounts and videos are made up.

**Sign in once for each account**

![Workspaces page with four demo accounts signed in](docs/screenshots/1-workspaces.png)

**Fill in one template**

![Template editor with a video, title, caption, hashtags and date](docs/screenshots/2-template.png)

**Check every platform and approve**

![Review page with the final TikTok and YouTube posts](docs/screenshots/4-review.png)

**See the week**

![Calendar with planned posts for each account](docs/screenshots/5-calendar.png)

## Install

You need 64-bit Windows 10 or 11 and Microsoft Edge.

1. Download `SMM-v0.1.0-windows-x64.zip` from [Releases](https://github.com/Jassim-Albreekan/my-social-manager/releases).
2. Extract it to a folder.
3. Open `SMM.exe`.

Windows may warn you because the app isn't signed. Choose **More info**, then **Run anyway** if you trust it.

To run it from the source code, install [Node.js 26](https://nodejs.org) or newer and open `SMM.cmd`. There is nothing to build and there are no packages to install.

The [guide](GUIDE.md) explains each page and how to connect an AI agent.

Closing the window leaves SMM running in the background. To stop it, end **Node.js JavaScript Runtime** in Task Manager or restart the PC. Do that before you delete the folder or replace it with a newer version.

## Before you use it

Platforms restrict automation. X doesn't allow scripts on its website at all, and any platform can limit or ban an account. Read their rules first. The risk is yours.

You type your passwords yourself, on the platform's own page. Your sign-ins, videos and posts stay on your PC until you post them. An AI agent sees whatever it opens in SMM, and it could approve a post itself, so use one you trust. SMM has no password. Don't run it on a PC you share with people you don't trust.

## How it's built

TypeScript on Node.js, SQLite, and plain JavaScript in the browser, with no npm packages. I built it with [Claude Code](https://claude.com/claude-code).

Run the tests with `npm test`.

## License

I haven't chosen a license yet. You can download SMM and try it. Please ask me before you reuse the code.
