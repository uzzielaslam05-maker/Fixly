// Splits text into pieces (paragraphs, or sentences for very long ones) so each can be checked and cached on its own
function chunkText(text, max = 1200) {
  const out = [];
  let pos = 0;
  for (const line of text.split("\n")) {
    if (line.trim().length >= 3) {
      if (line.length <= max) out.push({ start: pos, text: line });
      else {
        let s = 0;
        while (s < line.length) {
          let e = Math.min(s + max, line.length);
          if (e < line.length) {
            const dot = Math.max(line.lastIndexOf(". ", e), line.lastIndexOf("? ", e), line.lastIndexOf("! ", e));
            const space = line.lastIndexOf(" ", e);
            e = dot > s + 200 ? dot + 1 : space > s ? space : e;
          }
          out.push({ start: pos + s, text: line.slice(s, e) });
          s = e;
        }
      }
    }
    pos += line.length + 1;
  }
  return out;
}

// Turns the AI's mistakes into positions in the text (whole words only, no overlaps)
function locate(text, errors) {
  const letter = /[\p{L}\p{N}]/u;
  const found = [];
  for (const e of errors || []) {
    if (!e || !e.wrong || typeof e.right !== "string" || e.wrong === e.right) continue;
    const near = e.context ? text.indexOf(e.context) : -1;
    for (let at = text.indexOf(e.wrong, Math.max(near, 0)); at >= 0; at = text.indexOf(e.wrong, at + 1)) {
      const end = at + e.wrong.length;
      const insideWord =
        (letter.test(e.wrong[0]) && letter.test(text[at - 1] || "")) ||
        (letter.test(e.wrong.at(-1)) && letter.test(text[end] || ""));
      if (insideWord || found.some((f) => at < f.end && end > f.at)) continue;
      found.push({ at, end, wrong: e.wrong, right: e.right });
      break;
    }
  }
  return found.sort((a, b) => a.at - b.at);
}

// ----- rules that need no AI: always reliable, never use up the free limit -----
const NO_REPEAT = new Set(["had", "that", "is", "very", "so", "no", "ha", "bye", "yeah", "go", "knock", "blah", "really"]);
const ABBREV = /(?:^|\s)(?:e\.g|i\.e|etc|vs|mr|mrs|ms|dr|prof|approx|no|fig|st|jr|sr)\.$/i;

function localRules(text) {
  const out = [];
  // a lone "i", also in i'm / i'll / i've / i'd
  for (const m of text.matchAll(/(?<![\p{L}\p{N}'’.@\/_(-])i(?=['’](?:m|ll|ve|d)\b|(?![\p{L}\p{N}'’.@\/_)-]))/gu))
    out.push({ at: m.index, end: m.index + 1, wrong: "i", right: "I" });
  // a sentence that starts with a small letter
  for (const m of text.matchAll(/(^|[.!?]["')\]]*\s+)(\p{Ll}[\p{L}']*)(?![\p{N}@\/_:-]|\.\p{L})/gu)) {
    const word = m[2], at = m.index + m[1].length;
    if (word === "i" || /\p{Lu}/u.test(word.slice(1))) continue; // lone i is handled above; skip iPhone, eBay
    if (m[1]) {
      const before = text.slice(0, m.index + m[1].search(/[.!?]/) + 1);
      if (ABBREV.test(before) || /\d\.$/.test(before) || /\.\.$/.test(before)) continue;
    }
    out.push({ at, end: at + word.length, wrong: word, right: word[0].toUpperCase() + word.slice(1) });
  }
  // the same word twice in a row
  for (const m of text.matchAll(/(?<![\p{L}\p{N}])(\p{L}+)\s+\1(?![\p{L}\p{N}])/giu)) {
    if (NO_REPEAT.has(m[1].toLowerCase())) continue;
    const starts = /(^|[.!?]["')\]]*\s+)$/.test(text.slice(0, m.index)); // keep the capital at a sentence start
    out.push({ at: m.index, end: m.index + m[0].length, wrong: m[0], right: starts ? m[1][0].toUpperCase() + m[1].slice(1) : m[1] });
  }
  return out;
}

// AI mistakes + local rules, with no overlaps and ignored words removed
function findAll(text, errors, skip) {
  const ai = locate(text, errors);
  const out = [...ai];
  const taken = [];
  for (const f of localRules(text).sort((a, b) => a.at - b.at || b.end - a.end)) {
    if (taken.some((t) => f.at < t.end && f.end > t.at)) continue;
    taken.push(f);
    if (!ai.some((a) => f.at < a.end && f.end > a.at)) out.push(f);
  }
  return out.filter((f) => !(skip && skip(f.wrong))).sort((a, b) => a.at - b.at);
}

// ----- where Fixly stays quiet -----
// Google Docs, Sheets and Slides draw their own text, so use the paste box in the popup there
const HARD_SKIP = /^(docs|sheets|slides)\.google\.com$/i;
const SENSITIVE_WORDS = /bank|paypal|stripe|payment|checkout|wallet|coinbase|binance|robinhood|revolut|payoneer|venmo|wellsfargo|capitalone|jazzcash|easypaisa|meezan|nayapay|sadapay|1password|lastpass|bitwarden|dashlane|mychart|health|medical|clinic|hospital|pharmacy|insurance|nadra|\.gov(\.[a-z]{2})?$/i;
const SENSITIVE_LABEL = /(^|\.)(login|signin|sso|auth|accounts|secure|pay|id)\./i;
const SENSITIVE_PATH = /\/(log-?in|sign-?in|sign-?up|register|checkout|payment|billing|password|reset|verify|2fa|security)(\/|$|\?)/i;
const SENSITIVE_BRANDS = new Set(["chase", "hbl", "ubl", "mcb", "hsbc", "barclays", "santander", "amex", "americanexpress", "visa", "mastercard", "alfalah", "faysal", "scb", "citi", "wise"]);
function looksSensitive(hosts, path) {
  return hosts.some((h) => SENSITIVE_WORDS.test(h) || SENSITIVE_LABEL.test(h) || h.split(".").some((l) => SENSITIVE_BRANDS.has(l)))
    || SENSITIVE_PATH.test(path || "");
}
