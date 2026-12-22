<div align="center">

<img src="public/icon-192.png" width="88" alt="">

# Switchyard

**Forward Telegram messages between your chats, by your own rules, from your own private website.**

[![CI](https://github.com/23f3003492/switchyard/actions/workflows/ci.yml/badge.svg)](https://github.com/23f3003492/switchyard/actions/workflows/ci.yml)
[![Licence: MIT](https://img.shields.io/badge/licence-MIT-0a6b4d)](LICENSE)
[![Self-hosted](https://img.shields.io/badge/hosting-your%20own-15202b)](#why-self-hosted-only)

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2F23f3003492%2Fswitchyard&project-name=switchyard&repository-name=switchyard&env=APP_PASSWORD%2CAPP_SECRET&envDescription=APP_PASSWORD%3A%20what%20you%20type%20to%20open%20the%20app%2C%208%2B%20characters.%20APP_SECRET%3A%2032%2B%20random%20characters.&envLink=https%3A%2F%2Fgithub.com%2F23f3003492%2Fswitchyard%23the-two-settings&stores=%5B%7B%22type%22%3A%22integration%22%2C%22integrationSlug%22%3A%22upstash%22%2C%22productSlug%22%3A%22upstash-kv%22%7D%5D)

<img src="docs/home.jpg" width="190" alt="Home screen: a large green panel that reads On"> <img src="docs/rules.jpg" width="190" alt="List of rules, each with its own switch"> <img src="docs/edit-rule.jpg" width="190" alt="Editing a rule on a phone"> <img src="docs/activity.jpg" width="190" alt="Activity with a seven-day chart, in dark mode">

</div>

Switchyard watches the Telegram chats you choose and passes on the messages that match your rules. You put your own copy online once, for free, and then control it from your phone with one big switch.

**Contents:** [Features](#features) · [How it works](#how-it-works) · [Set it up](#set-it-up) · [Your first rule](#your-first-rule) · [Safety](#before-you-rely-on-it) · [Problems](#when-something-doesnt-work) · [Update or remove](#update-or-remove-it) · [Develop](#develop)

## Features

| | |
|---|---|
| **One switch** | The top of the home screen turns everything on or off. Off stops sending at once, even halfway through a run. |
| **Works like an app** | Add it to your home screen. On Android, holding the icon offers "Turn on" and "Turn off". Light and dark. |
| **Detailed rules** | Filter by type, words, file name, size, sender, day and time. Send one chat to many, with priorities. |
| **Knows releases** | Tells movies, series, episode packs and split files apart from their names. |
| **Tidy captions** | Send without "Forwarded from", strip links, tags and emoji, add text, find and replace. |
| **Try before you send** | Paste a real caption into a rule and see at once whether it passes and what comes out. |
| **Old messages too** | Import a chat's history. A preview shows how many would be sent. |
| **No doubles** | Remembers what was sent, and can spot the same file arriving from another chat. |
| **Keeps up** | Copies later edits and deletions if you want, and offers what you missed while it was off. |

<div align="center"><img src="docs/desktop.jpg" width="720" alt="The same app on a computer: the switch on the left, activity on the right"></div>

## How it works

```mermaid
flowchart LR
  P["Your phone"] -- "switch and rules" --> V["Your copy on Vercel"]
  C["cron-job.org"] -- "every 5 minutes" --> V
  V <-- "as you" --> T["Telegram"]
  V <--> D[("Your Upstash database")]
```

Free hosting can't stay connected to Telegram all day. So a free scheduler wakes your copy every few minutes. It connects, picks up everything posted since last time, applies your rules, forwards and disconnects.

- Messages arrive **within about five minutes, not instantly**.
- If a check is missed, the next one picks up where the last one stopped.

### Why self-hosted only

Forwarding from your chats needs a login to your Telegram account. Nobody should hold that for you. **There is no public Switchyard service, and the authors run no server.** Your login, rules and history stay in accounts that belong to you. If you find a site offering Switchyard as a service, don't log in there.

## Set it up

It takes about ten minutes and needs no coding. You need Telegram and free accounts at [GitHub](https://github.com), [Vercel](https://vercel.com) and [cron-job.org](https://cron-job.org).

**1. Put your copy online.** Press **Deploy with Vercel** at the top. Fill in [the two settings](#the-two-settings). When asked for storage, add **Upstash Redis** on the free plan.

> Not asked for storage? Finish anyway. Then open your project on Vercel, go to **Storage**, create an Upstash Redis database, connect it to the project and redeploy.

**2. Open your site** and enter your password.

**3. Connect Telegram.** Create an API ID and hash at [my.telegram.org/apps](https://my.telegram.org/apps). Enter them under **Settings → Connect Telegram**, then log in with your phone number or a QR code.

**4. Turn on automatic checks.** Copy the address under **Settings → Automatic checks**. At cron-job.org, create a job with that address that runs every 5 minutes.

**5. Put it on your phone.** Open your site there and choose **Add to Home Screen** in the browser menu (**Share** on iPhone).

### The two settings

| Name | What it is |
|---|---|
| `APP_PASSWORD` | What you type to open the app, at least 8 characters. **It guards your Telegram account, so make it long and unique.** |
| `APP_SECRET` | Random text that encrypts your Telegram login, at least 16 characters, better 32 or more. A password manager can make one. If you change it later, connect Telegram and set up the checks again. |

## Your first rule

1. Go to **Rules → New rule**. Start from a preset if one fits.
2. Choose the chat to forward **from** and one or more to forward **to**.
3. Open **Try it**, paste a real caption and see what would happen.
4. Save, go **Home** and switch on.

Try it between two chats of your own first. New rules start with messages posted from then on. For older ones, use **Rules → Import history**.

<details>
<summary><b>Sending each kind of file to its own chat</b></summary>

Make one rule per destination, all from the same source, and turn on **Stop after this rule** in each. Rules with a higher priority are checked first:

| Priority | Detected release | Goes to |
|---|---|---|
| 30 | Episode pack | Packs |
| 20 | TV show | Series |
| 10 | Movie | Movies |

An episode pack is also a TV show. Because its rule is checked first and stops the others, it ends up in one place only.

</details>

## Before you rely on it

- **This uses your personal Telegram account.** Accounts that send too fast can be limited or banned. Keep the pause between messages at 1.2 seconds or more, and longer for big imports.
- **Only forward what you have the right to share**, and follow [Telegram's terms](https://telegram.org/tos). Chats that block saving and forwarding are skipped.
- **Free plans have limits.** Vercel's is for personal, non-commercial use. A check every 5 minutes fits. Checking more often can use up its 4 CPU-hours a month, and Vercel may then pause your account.
- **Edits and deletions** are followed for the last 100 such messages of each chat. Edits need "Send as a copy".
- If caption edits change the text, its bold and hidden links are lost. Adding text above or below keeps them.

How your data is protected is described in [SECURITY.md](SECURITY.md).

## When something doesn't work

| What you see | What to do |
|---|---|
| "Almost there" | The database or a setting is missing. The page says which. Add it on Vercel, then redeploy. |
| Nothing is forwarded | Check that the switch and the rule are on, and that **Settings → Automatic checks** says "Working". **Activity** gives the reason for every skipped message. |
| "Telegram asked for a pause" | You reached a sending limit. It continues by itself. Choose a longer pause between messages. |
| "Telegram ended this login" | Connect again in Settings. |
| "Pick … again in the rule" | Open the rule and choose the chat once more. This can happen after importing rules. |

Still stuck? [Open an issue](https://github.com/23f3003492/switchyard/issues/new/choose), without phone numbers, API hashes or private messages.

## Update or remove it

**Update:** the Deploy button gives you your own copy of this repository. To get a new version, clone your copy and run this in it. Vercel redeploys by itself, and your rules and login stay.

```
git fetch https://github.com/23f3003492/switchyard.git main
git checkout FETCH_HEAD -- .
git commit -m "Update Switchyard"
git push
```

This replaces the project's files, including any you changed yourself.

**Remove:** choose **Settings → Erase everything**, delete the job at cron-job.org, then delete the project and database on Vercel.

## Develop

Needs Node.js 22.18 or newer.

```
git clone https://github.com/23f3003492/switchyard.git
cd switchyard
npm install
npm run demo
```

The demo opens at `localhost:3210` with the password `demo-password`. It is the whole app with a pretend Telegram, so you need no account.

| Command | Does |
|---|---|
| `npm test` | Tests the rules, the forwarding worker and the database client |
| `npm run typecheck` | Checks types |
| `npm run build` | Makes a production build |

| Path | Contents |
|---|---|
| `lib/engine.ts` | Rule matching and caption edits, shared by server and browser |
| `lib/worker.ts` | Checks, sending, retries, duplicate protection, sync, imports |
| `lib/telegram.ts` | The Telegram connection |
| `lib/store.ts` | The database client |
| `app/api/[...path]/route.ts` | The API |
| `components/` | The interface |

Built with [Next.js](https://nextjs.org) and [GramJS](https://github.com/gram-js/gramjs). Contributions are welcome: start with [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits and licence

[MIT](LICENSE). The feature set was inspired by the public documentation of [ForwardX](https://github.com/weebzone/ForwardX), an Android app by Karan (Weebzone). Switchyard is a separate project with its own code and design. It isn't affiliated with ForwardX, Telegram or Vercel.
