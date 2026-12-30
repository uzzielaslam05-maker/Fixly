<p align="center">
  <img src="docs/logo.png" alt="Fixly logo" width="120">
</p>

<h1 align="center">Fixly</h1>

<p align="center">
  <b>AI spelling and grammar checking that underlines your mistakes as you type, on every website.</b><br>
  A personal Chrome extension (Manifest V3) powered by the free Groq API.
</p>

<p align="center">
  <img src="docs/hover-box.png" alt="Fixly underlining mistakes and showing fixes in a hover box" width="560">
</p>

## Why Fixly

Most grammar checkers are locked to one product or hide the good features behind a paywall. Fixly is a small, readable extension that brings detailed proofreading to any text box you write in: chats, emails, social posts, notes, and even AI chat sites. You bring your own free Groq API key, so there is no subscription and no account with me.

## Features

- **Detailed checking:** spelling, grammar, capital letters, punctuation, apostrophes, repeated words and missing question marks.
- **Underlines as you type:** mistakes are underlined a moment after you stop typing.
- **A logo that tells you the result:** the Fixly logo next to your cursor turns **red** (with a count) when there are mistakes, **green** when everything is fine, and **amber** when something is wrong with the connection.
- **One-click fixes:** hover over the logo to see every suggestion. Click one to apply it, **Ignore** a word for good, or **Fix all** (`Alt+Shift+F`).
- **Fix all that keeps going:** after fixing, Fixly re-checks the text up to three times, because the AI often finds more.
- **Works everywhere:** rich editors (Gmail, LinkedIn, WhatsApp Web, Notion, Instagram, AI chat sites) and plain text fields.
- **Privacy-minded defaults:** it skips banks, payments, login pages, health and government sites, password and card fields, code editors and search boxes. You can switch any site on or off.
- **Fast and light:** only the paragraph you changed is re-checked, and results are cached.
- **No-AI rules built in:** a lone `i`, a sentence that starts with a small letter, and doubled words are caught instantly and never use up your free limit.
- **Backup model:** if the first model fails or hits its limit, Fixly switches to a second one automatically.

<p align="center">
  <img src="docs/logo-states.png" alt="Fixly logo while checking, with mistakes (red), all fine (green) and a problem (amber)" width="640"><br>
  <sub>Left to right: checking, mistakes found, all fine, problem.</sub>
</p>

## Install

Fixly is not on the Chrome Web Store. You load it yourself, and it stays private on your computer.

1. Download or clone this repository.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the `Fixly` folder (the one that contains `manifest.json`).
5. Pin Fixly from the puzzle-piece menu so its icon stays in your toolbar.

Keep the folder where it is, because Chrome runs the extension from it. After you change any code, click the reload icon on Fixly in `chrome://extensions`.

## Set up your free Groq key

1. Create a free account at [console.groq.com](https://console.groq.com) (no credit card needed).
2. Go to **API Keys**, create a key, and copy it.
3. Click the Fixly icon, open **Groq connection**, and paste the key.

The key is stored only in your browser (`chrome.storage.local`). It is never written into the code, so it is safe to publish this repository.

## Using Fixly

| What | How |
| --- | --- |
| Check as you type | Just write. Pause for about 1.5 seconds. |
| See the suggestions | Hover over the Fixly logo beside your cursor. |
| Fix one mistake | Click it in the list. |
| Fix everything | Click **Fix all**, or press `Alt+Shift+F`. |
| Stop flagging a word | Click **Ignore** (you can edit the list in the popup). |
| Close the box | Press `Esc` or move the mouse away. |
| Turn it off for a site | Use **Check on this site** in the popup. |
| Pause for a while | **Pause for 1 hour** in the popup. |
| Google Docs, Sheets, Slides | Use the paste box in the popup (these apps draw their own text). |

You can change the shortcut at `chrome://extensions/shortcuts`.

<p align="center">
  <img src="docs/popup.png" alt="Fixly popup" width="300">
</p>

## Privacy

- Text is sent **only to the Groq API** (`api.groq.com`), and only when checking is on for that site. Each request contains the paragraph being checked.
- There is no analytics, tracking or server of mine in between.
- Sensitive sites and fields are skipped by default (see Features). You can override the site list in the popup.
- Your API key stays in your browser.

Anything you type in a checked box is sent to a third-party AI service. Use **Pause** or switch the site off when writing something you would not want to share.

## How it works

```
 you type ──► content.js ──► splits text into paragraphs ──► cache hit? ──► underline
                  │                                              │ no
                  │                                              ▼
                  │                                   background.js (service worker)
                  │                                              │  Groq chat API
                  │                                              │  model → backup model
                  ▼                                              ▼
        local rules (no AI)  ◄───────── merge ◄──────── list of mistakes
```

- `content.js` reads the text box, splits it into paragraphs, and only asks the AI about paragraphs that changed. It draws underlines with the CSS Custom Highlight API for rich editors, and with an overlay layer for `textarea` and `input` fields. Fixes are applied by selecting the word and inserting the correction, as if you had typed it.
- `background.js` talks to Groq. It handles rate limits (it cools a model down and uses the backup), retries when Groq rejects an answer as invalid JSON, counts requests, and sets the toolbar badge.
- `locate.js` holds the shared helpers: paragraph splitting, finding mistakes in the text, the no-AI rules, and the list of sensitive sites.

## Project structure

```
Fixly/
├── manifest.json      Manifest V3 settings, permissions, shortcut
├── background.js      Groq calls, prompt, model fallback, usage counter
├── content.js         Text-box detection, underlines, hover box, fixes
├── locate.js          Paragraph splitting, no-AI rules, sensitive-site list
├── popup.html / .js  Settings popup
└── icons/             Logo and the red / green / amber states
```

## Limitations

- **Free limits:** Groq's free plan limits requests per minute and per day, and those limits change. Check yours at `console.groq.com/settings/limits`. The popup shows how many checks you have used today.
- **AI is not perfect:** it can miss a mistake or suggest a change you do not want. Fix all re-checks to catch more, and **Ignore** removes suggestions you disagree with.
- **English only,** tuned for general writing, not code or specialist text.
- **Google Docs, Sheets and Slides** are not supported directly (use the paste box).
- **Browser support:** developed and tested in Chrome. Other Chromium-based browsers may work.
- **Testing status:** the logic is covered by automated browser tests with mocked AI replies, and the extension has been confirmed on WhatsApp Web. Other sites should work but have had less real-world testing, so please open an issue if one misbehaves.

## Troubleshooting

| Problem | What to try |
| --- | --- |
| Nothing is underlined | Check that the popup says **Key saved**, that checking is on, the site is not switched off or paused, and that the site is not on the skipped list. |
| Logo is amber | Open the hover box to read the message (missing key, rate limit, or a model problem). |
| "Free limit reached" | Wait a few minutes, or set a different **Backup model** in the popup. |
| "Groq error 400" | Fixly retries on its own and then tries the backup model. If it keeps happening, pick another model. |
| Shortcut does nothing | Click inside the text box first, and check `chrome://extensions/shortcuts`. |

## Ideas for later

- Test and tune it on more real-world sites
- An optional on-device model for fully private checking

## Built by

Made by [@uzzielaslam05-maker](https://github.com/uzzielaslam05-maker) as a personal tool and portfolio project.

## License

MIT. Add a `LICENSE` file to the repository root before publishing.
