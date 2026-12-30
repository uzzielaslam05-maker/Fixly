const $ = (id) => document.getElementById(id);
let dict = [];
// mark whatever is scrolling for a moment, so its scroll bar fades in and then away
addEventListener("scroll", (e) => {
  const t = e.target === document ? document.documentElement : e.target;
  t.classList.add("scrolling");
  clearTimeout(t._fade);
  t._fade = setTimeout(() => t.classList.remove("scrolling"), 900);
}, true);
const showKey = () => {
  const has = !!$("key").value.trim();
  $("keyMeta").textContent = has ? "Key saved" : "Key needed";
  $("keyMeta").className = "meta " + (has ? "ok" : "warn");
};
const showDict = () => { $("dictMeta").textContent = dict.length ? dict.length + (dict.length === 1 ? " word" : " words") : "None"; };

async function init() {
  const s = await chrome.storage.local.get(["key", "on", "model", "backup", "dict", "offSites", "onSites", "pausedUntil", "usage"]);
  $("key").value = s.key || "";
  $("on").checked = s.on !== false;
  $("model").value = s.model || "";
  $("backup").value = s.backup || "";
  dict = s.dict || [];
  $("dict").value = dict.join("\n");
  showKey(); showDict();
  $("groq").open = !s.key; // first run: show where to paste the key

  const day = new Date().toLocaleDateString("en-CA");
  $("usage").textContent = "Checks today: " + (s.usage?.day === day ? s.usage.n : 0) + ". Your exact free limit is on console.groq.com/settings/limits";

  let host = "", path = "";
  try {
    const u = new URL((await chrome.tabs.query({ active: true, currentWindow: true }))[0].url);
    if (/^https?:$/.test(u.protocol)) { host = u.hostname; path = u.pathname; }
  } catch {}
  const onSites = s.onSites || [], offSites = s.offSites || [];
  const never = HARD_SKIP.test(host);
  const skipped = !never && looksSensitive([host], path) && !onSites.includes(host);
  $("site").disabled = !host || never;
  $("siteLabel").textContent = !host ? "Open a website to switch Fixly on or off for it"
    : never ? "Fixly can't read Google Docs, Sheets or Slides. Use the paste box below."
    : skipped ? "Fixly skips " + host + " because it looks sensitive. Switch on to check here."
    : "Check on " + host;
  $("site").checked = !!host && !never && !skipped && !offSites.includes(host);
  $("site").onchange = async () => {
    const cur = await chrome.storage.local.get(["offSites", "onSites"]);
    const off = (cur.offSites || []).filter((h) => h !== host);
    const on = (cur.onSites || []).filter((h) => h !== host);
    if ($("site").checked) chrome.storage.local.set({ offSites: off, onSites: looksSensitive([host], path) ? [...on, host] : on });
    else chrome.storage.local.set({ offSites: [...off, host], onSites: on });
  };

  const showPause = (until) => {
    const paused = until > Date.now();
    $("pause").textContent = paused ? "Resume now" : "Pause for 1 hour";
    $("pauseNote").textContent = paused ? "Paused until " + new Date(until).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
    $("pause").onclick = () => {
      const next = paused ? 0 : Date.now() + 3600 * 1000;
      chrome.storage.local.set({ pausedUntil: next });
      showPause(next);
    };
  };
  showPause(s.pausedUntil || 0);
}

$("key").oninput = () => { chrome.storage.local.set({ key: $("key").value.trim() }); showKey(); };
$("model").oninput = () => chrome.storage.local.set({ model: $("model").value.trim() });
$("backup").oninput = () => chrome.storage.local.set({ backup: $("backup").value.trim() });
$("on").onchange = () => chrome.storage.local.set({ on: $("on").checked });
$("dict").oninput = () => {
  dict = [...new Set($("dict").value.split("\n").map((w) => w.toLowerCase().trim()).filter(Boolean))];
  chrome.storage.local.set({ dict });
  showDict();
};

$("go").onclick = async () => {
  const full = $("text").value;
  const original = full.slice(0, 20000);
  const chunks = chunkText(original);
  if (!chunks.length) return;
  const fixes = [];
  for (let i = 0; i < chunks.length; i++) {
    $("status").textContent = "Checking " + (i + 1) + " of " + chunks.length + "...";
    const res = await chrome.runtime.sendMessage({ type: "check", text: chunks[i].text });
    if (!res || res.problem) return ($("status").textContent = res?.problem || "Fixly was reloaded. Reopen the popup.");
    for (const f of findAll(chunks[i].text, res.errors, (w) => dict.includes(w.toLowerCase().trim()))) {
      fixes.push({ at: chunks[i].start + f.at, end: chunks[i].start + f.end, right: f.right });
    }
  }
  let out = original;
  for (const f of fixes.sort((a, b) => b.at - a.at)) out = out.slice(0, f.at) + f.right + out.slice(f.end);
  $("text").value = out + full.slice(20000);
  $("status").textContent = fixes.length ? "Fixed " + fixes.length + " mistake(s)." : "No mistakes found.";
};
$("copy").onclick = () => navigator.clipboard.writeText($("text").value);

init();
