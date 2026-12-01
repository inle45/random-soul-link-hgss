// Soul Link visual identity: line icons instead of emojis.
// Every emoji written by the page (toasts, panels, overlays) is swapped for
// an inline SVG icon that follows the text colour.
(() => {
  const P = {
    heart: '<path d="M12 20s-7-4.4-9.2-8.6C1.2 8.3 3 5 6.4 5c2 0 3.2 1.1 3.9 2.2h3.4C14.4 6.1 15.6 5 17.6 5 21 5 22.8 8.3 21.2 11.4 19 15.6 12 20 12 20z"/>',
    heal: '<path d="M12 20s-7-4.4-9.2-8.6C1.2 8.3 3 5 6.4 5c2 0 3.2 1.1 3.9 2.2h3.4C14.4 6.1 15.6 5 17.6 5 21 5 22.8 8.3 21.2 11.4 19 15.6 12 20 12 20z"/><path d="M12 9.5v5M9.5 12h5"/>',
    broken: '<path d="M12 20s-7-4.4-9.2-8.6C1.2 8.3 3 5 6.4 5c2 0 3.6 1.4 4.3 2.6L9 11l3 2-1.5 3.5M13.3 7.6C14 6.4 15.6 5 17.6 5 21 5 22.8 8.3 21.2 11.4 19.4 15 13.5 18.9 12.6 19.5"/>',
    pc: '<rect x="3" y="4" width="18" height="12" rx="1.5"/><path d="M8 20h8M12 16v4"/>',
    screen: '<rect x="2" y="3" width="20" height="14" rx="1.5"/><path d="M8 21h8M12 17v4"/><circle cx="12" cy="10" r="2.2"/>',
    book: '<path d="M4 5.5C4 4.7 4.7 4 5.5 4H12v16H5.5C4.7 20 4 19.3 4 18.5z"/><path d="M12 4h6.5c.8 0 1.5.7 1.5 1.5v13c0 .8-.7 1.5-1.5 1.5H12"/>',
    grave: '<path d="M6 21V10a6 6 0 0 1 12 0v11"/><path d="M4 21h16M12 9v6M9.5 11.5h5"/>',
    skull: '<path d="M5 15.5V11a7 7 0 0 1 14 0v4.5c0 .8-.7 1.5-1.5 1.5H16v3H8v-3H6.5c-.8 0-1.5-.7-1.5-1.5z"/><circle cx="9" cy="11.5" r="1.6"/><circle cx="15" cy="11.5" r="1.6"/><path d="M11 20v-2M13 20v-2"/>',
    dice: '<rect x="3.5" y="3.5" width="17" height="17" rx="3"/><circle cx="8.5" cy="8.5" r="1"/><circle cx="15.5" cy="15.5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="15.5" cy="8.5" r="1"/><circle cx="8.5" cy="15.5" r="1"/>',
    trophy: '<path d="M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M7 6H4v1a3 3 0 0 0 3 3M17 6h3v1a3 3 0 0 1-3 3M12 14v3M8 20h8M9.5 17h5"/>',
    slow: '<path d="M3 17h15a3 3 0 0 0 3-3v-1h-2"/><path d="M5 17a6 6 0 0 1 12 0"/><path d="M8 17v-3M14 17v-3M11 11v6"/>',
    ff: '<path d="M3 6l8 6-8 6zM12 6l8 6-8 6z"/>',
    refresh: '<path d="M20 11a8 8 0 0 0-14.5-4.5L4 8M4 4v4h4M4 13a8 8 0 0 0 14.5 4.5L20 16M20 20v-4h-4"/>',
    cloud: '<path d="M7 18h10a4 4 0 0 0 .6-8A6 6 0 0 0 6.2 9.4 4.3 4.3 0 0 0 7 18z"/>',
    swords: '<path d="M14.5 17.5L3 6V3h3l11.5 11.5M13 19l6-6M16 16l4 4M19 21l2-2M9.5 6.5L14 2h3v3l-4.5 4.5M5 14l-2 2 2 2M8 17l-2 2"/>',
    warn: '<path d="M12 3l10 18H2z"/><path d="M12 10v5M12 18v.01"/>',
    dot: '<circle cx="12" cy="12" r="5" fill="currentColor"/>',
    check: '<path d="M4 12.5l5 5L20 6.5"/>',
    sparkle: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
    question: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 0 1 5 0c0 1.7-2.5 2-2.5 4M12 17v.01"/>',
    swirl: '<path d="M12 12a2 2 0 1 1 2-2 4 4 0 0 1-4 4 6 6 0 0 1-6-6M12 12a6 6 0 0 1 6 6"/><path d="M20 12a8 8 0 1 1-8-8"/>',
    pad: '<path d="M7 7h10a5 5 0 0 1 4.7 6.7l-.9 2.6a2.6 2.6 0 0 1-4.4.8L14.5 15h-5l-1.9 2.1a2.6 2.6 0 0 1-4.4-.8l-.9-2.6A5 5 0 0 1 7 7z"/><path d="M8 10v3M6.5 11.5h3M15.5 11h.01M17.5 12.5h.01"/>',
    slot: '<rect x="3" y="5" width="15" height="14" rx="2"/><path d="M7 9v6M10.5 9v6M14 9v6M18 10h2V6"/><circle cx="20" cy="5" r="1.2"/>',
    dragon: '<path d="M4 18c3 0 4-2 4-5s2-6 6-6c3 0 5 2 6 4l-3 .5L19 14c-1 3-4 5-7 5H4z"/><path d="M14 7l-1-3 3 2M15 10.5h.01"/>',
    bug: '<rect x="7" y="8" width="10" height="12" rx="5"/><path d="M9 8a3 3 0 0 1 6 0M12 12v8M3 13h4M17 13h4M4 7l3 2M20 7l-3 2M4 19l3-2M20 19l-3-2"/>',
    ghost: '<path d="M5 20V11a7 7 0 0 1 14 0v9l-2.3-1.7L14.3 20 12 18.3 9.7 20l-2.4-1.7z"/><circle cx="9.5" cy="11" r="1"/><circle cx="14.5" cy="11" r="1"/>',
    wind: '<path d="M3 9h11a3 3 0 1 0-3-3M3 15h15a3 3 0 1 1-3 3M3 12h7"/>',
    power: '<path d="M7 20l2-7-3-2 4-8h6l-3 6h4l-8 11z"/>',
    save: '<path d="M5 3h11l3 3v13a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M7 3v5h8V3M7 21v-7h10v7"/>',
    chart: '<path d="M3 20h18M5 16l5-5 4 3 6-7"/><path d="M15 7h5v5"/>',
    lock: '<rect x="4.5" y="10.5" width="15" height="10" rx="2"/><path d="M8 10.5V7a4 4 0 0 1 8 0v3.5"/>',
    live: '<circle cx="12" cy="12" r="4" fill="currentColor"/><path d="M6.3 6.3a8 8 0 0 0 0 11.4M17.7 6.3a8 8 0 0 1 0 11.4"/>',
    angry: '<circle cx="12" cy="12" r="9"/><path d="M8 9l2.5 1.5M16 9l-2.5 1.5M8.5 16.5a4.5 4.5 0 0 1 7 0"/>',
    wow: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="15.5" r="2"/><path d="M9 9.5h.01M15 9.5h.01"/>',
    ban: '<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>',
    square: '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>',
    ball: '<circle cx="12" cy="12" r="9"/><path d="M3 12h6M15 12h6"/><circle cx="12" cy="12" r="3"/>',
    egg: '<path d="M12 3c3.5 0 7 5.5 7 10a7 7 0 0 1-14 0c0-4.5 3.5-10 7-10z"/>',
    hourglass: '<path d="M6 3h12M6 21h12M7 3c0 5 5 6 5 9s-5 4-5 9M17 3c0 5-5 6-5 9s5 4 5 9"/>',
    star: '<path d="M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" fill="currentColor"/>',
  };
  const EMOJI = {
    "⏩": "ff", "⚰": "grave", "❤": "heal", "🎲": "dice", "🏆": "trophy", "🐢": "slow", "💀": "skull", "💻": "pc",
    "📖": "book", "🔄": "refresh", "🔁": "refresh", "🖥": "screen", "☁": "cloud", "⚔": "swords", "⚠": "warn",
    "⚫": "dot", "✔": "check", "✨": "sparkle", "❓": "question", "🌀": "swirl", "🎮": "pad", "🎰": "slot",
    "🐉": "dragon", "🐞": "bug", "👻": "ghost", "💔": "broken", "💨": "wind", "💪": "power", "💾": "save",
    "📈": "chart", "🔒": "lock", "🔴": "live", "😡": "angry", "😮": "wow", "🚑": "heal", "🚫": "ban",
    "🟢": "dot", "🟩": "square", "🟥": "square", "🥎": "ball", "🥚": "egg", "⏳": "hourglass",
  };
  const svg = (name, cls) => `<svg class="ic ic-${name}${cls ? " " + cls : ""}" viewBox="0 0 24 24" aria-hidden="true">${P[name]}</svg>`;
  window.icon = svg;
  const keys = Object.keys(EMOJI).map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const RE = new RegExp(`(${keys.join("|")})\\uFE0F?`, "g");
  const TINT = { "🟢": "ok", "🟩": "ok", "🟥": "bad", "🔴": "bad", "⚫": "mute", "❤": "bad", "💀": "bad", "💔": "bad", "✨": "acc", "🏆": "acc" };

  function swapText(node) {
    const t = node.nodeValue;
    RE.lastIndex = 0;
    if (!RE.test(t)) return;
    const span = document.createElement("span");
    span.className = "ic-wrap";
    span.innerHTML = t.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]))
      .replace(RE, (m, e) => svg(EMOJI[e], TINT[e] ? "t-" + TINT[e] : ""));
    node.replaceWith(...span.childNodes);
  }
  function walk(root) {
    if (root.nodeType === 3) return swapText(root);
    if (root.nodeType !== 1 || root.closest?.("#game, svg, script, style, textarea, input, select, option")) return;
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const list = [];
    while (tw.nextNode()) list.push(tw.currentNode);
    list.forEach((n) => { if (!n.parentElement?.closest("#game, script, style, option, select")) swapText(n); });
  }
  const start = () => {
    walk(document.body);
    new MutationObserver((ms) => ms.forEach((m) => {
      m.addedNodes.forEach(walk);
      if (m.type === "characterData") swapText(m.target);
    })).observe(document.body, { childList: true, subtree: true, characterData: true });
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();

// Installable app (Android: "Add to home screen" with icon, full screen)
(() => {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
  let prompt = null;
  const buttons = () => ["install", "install-home"].map((id) => document.getElementById(id)).filter(Boolean);
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    prompt = e;
    buttons().forEach((b) => b.classList.remove("hidden"));
  });
  window.addEventListener("appinstalled", () => buttons().forEach((b) => b.classList.add("hidden")));
  document.addEventListener("click", async (e) => {
    const b = e.target.closest("#install, #install-home");
    if (!b || !prompt) return;
    prompt.prompt();
    await prompt.userChoice.catch(() => {});
    prompt = null;
    buttons().forEach((x) => x.classList.add("hidden"));
  });
})();
