"use strict";
{
  const $ = (id) => document.getElementById(id);
  const VIEWS = ["dashboard", "log", "wake", "evening", "analytics", "history", "options", "token"];
  const ALIASES = { nap: "log", patterns: "analytics" };          // older links
  const PARENT = { wake: "log", evening: "dashboard", token: "options" }; // what the menu highlights
  const ONSET = {
    fast: ["Fast", "Out within minutes", "M4 5c6 0 6 16 12 16h20"],
    slow: ["Slow", "Took a while", "M4 5c18 0 14 16 32 16"],
    not_really: ["Not really", "Rested, barely slept", "M4 9c5-6 8 5 13 0s8 5 13 0 5-1 6-1"],
  };
  const WORDS = {
    feeling: ["Groggy", "Tired", "Okay", "Refreshed", "Sharp"],
    productivity: ["Nothing done", "A little done", "Some done", "Most of it done", "All of it done"],
  };
  const RANGES = [[4, "4 weeks"], [13, "3 months"], [0, "All naps"]];
  const FILTERS = { all: "All", rate: "To rate", out: "Left out" };
  const MIN_FOR_PATTERN = 3; // naps needed before a length is called out
  const PAGE = 60;

  let naps = [], stats = null, error = null, view = "", seq = 0;
  let eveningId = null, range = 0, filter = "all", limit = PAGE;

  /* ---- Helpers ---- */
  const store = {
    get(k) { try { return localStorage.getItem("napiq-" + k) || ""; } catch { return ""; } },
    set(k, v) { try { localStorage.setItem("napiq-" + k, v); } catch {} },
  };
  // Half-finished answers survive the phone reloading the page.
  const drafts = {
    get(k) { try { return JSON.parse(sessionStorage.getItem("napiq-" + k)) || {}; } catch { return {}; } },
    set(k, v) { try { sessionStorage.setItem("napiq-" + k, JSON.stringify(v)); } catch {} },
  };
  const time = (iso) => new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const midnight = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const dayDiff = (iso) => Math.round((midnight(new Date()) - midnight(new Date(iso))) / 864e5);
  const shortDate = (d) => d.toLocaleDateString([], { month: "short", day: "numeric" });
  const dayName = (iso) => {
    const n = dayDiff(iso);
    return n === 0 ? "Today" : n === 1 ? "Yesterday" : new Date(iso).toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  };
  const length = (min) => (min < 1 ? "Under 1 min" : min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ""}`);
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  const bucketName = (b) => (b.min === 0 ? `<${b.max}` : b.max > 180 ? `${b.min}+` : `${b.min}–${b.max - 1}`);
  const bucketWords = (b) => (b.min === 0 ? `under ${b.max} minutes` : b.max > 180 ? `of ${b.min} minutes or more` : `of ${b.min} to ${b.max - 1} minutes`);
  const mean = (list) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
  const running = () => naps.find((n) => n.status === "active");
  const complete = (list) => list.filter((n) => n.status === "complete");
  const rated = (list) => complete(list).filter((n) => n.productivity);
  // Only today and yesterday: an older evening would be a guess.
  const canRate = (n) => n.status === "complete" && !n.productivity && dayDiff(n.started_at) <= 1;

  function el(tag, props = {}, ...kids) {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...kids);
    return node;
  }
  const link = (label, className, href) => el("a", { className, href, textContent: label });
  function button(label, className, onclick) {
    const b = el("button", { type: "button", className, textContent: label });
    b.onclick = () => onclick(b);
    return b;
  }
  const startButton = (label = "Start nap") => button(label, "btn primary", (b) => act(b, () => api.start(), () => go("log")));

  let toastTimer;
  function toast(text) {
    $("toast").textContent = text;
    $("toast").classList.add("on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => $("toast").classList.remove("on"), 3500);
  }

  /* ---- Loading and saving ---- */
  async function refresh() {
    const mine = ++seq;
    try {
      const [list, summary] = await Promise.all([api.list(), api.stats()]);
      if (mine !== seq) return;
      [naps, stats, error] = [list, summary, null];
    } catch (e) {
      if (mine !== seq) return;
      error = e;
      if (e.status === 401) return go("token");
    }
    render();
  }
  async function act(control, work, done, failed) {
    if (control.disabled) return;
    control.disabled = true;
    try {
      const result = await work();
      // Leave the finished screen before reloading, so it doesn't redraw without its nap.
      if (result) naps = naps.some((n) => n.id === result.id) ? naps.map((n) => (n.id === result.id ? result : n)) : [result, ...naps];
      done?.();
      await refresh();
    } catch (e) {
      if (e.status === 401) go("token");
      else if (failed) failed(e);
      else if (e.status === 409) { toast("That was already saved."); go("dashboard"); await refresh(); }
      else toast(`${e.message} Nothing was saved.`);
    } finally {
      control.disabled = false;
    }
  }

  /* ---- Moving between screens ---- */
  function go(name) {
    if (location.hash !== "#" + name) location.hash = name;
    route(); // now, not on the later hashchange event
  }
  function route() {
    const asked = location.hash.slice(1);
    const next = VIEWS.includes(asked) ? asked : ALIASES[asked] || "dashboard";
    const moved = view && next !== view;
    view = next;
    if (moved && view === "history") limit = PAGE;
    render();
    if (moved) { $("app").scrollTop = 0; document.querySelector(".view:not([hidden]) h1")?.focus({ preventScroll: true }); }
  }
  const RENDER = { dashboard: renderDashboard, log: renderLog, wake: renderWake, evening: renderEvening, analytics: renderAnalytics, history: renderHistory, options: renderSettings };
  function render() {
    const waiting = !stats && !["options", "token"].includes(view);
    for (const v of VIEWS) $("view-" + v).hidden = waiting || v !== view;
    $("view-status").hidden = !waiting;
    $("stale").hidden = !(stats && error);
    for (const a of $("nav").querySelectorAll("a:not(.brand)")) {
      if (a.hash === "#" + (PARENT[view] || view)) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
      a.classList.toggle("live", a.hash === "#log" && Boolean(running()));
    }
    if (waiting) {
      $("status-title").textContent = error ? "No connection" : "Loading your naps";
      $("status-text").textContent = error ? error.message : "";
      $("retry").hidden = !error;
      return;
    }
    RENDER[view]?.();
    tick();
  }

  /* ---- Timer ---- */
  function tick() {
    const nap = running();
    if (!nap) return;
    const s = Math.max(0, Math.floor((Date.now() - Date.parse(nap.started_at)) / 1000));
    if (s >= (MAX_NAP_MIN + 1) * 60) { nap.status = "incomplete"; render(); refresh(); return; }
    const pad = (n) => String(n).padStart(2, "0");
    const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
    const text = h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
    for (const clock of document.querySelectorAll(".view:not([hidden]) .clock")) {
      clock.replaceChildren(...[...text].map((c) => el("i", { className: c === ":" ? "c" : "", textContent: c })));
    }
    if (view === "wake") $("wake-sub").textContent = `${length(Math.floor(s / 60))} in bed so far. Saving ends the nap.`;
  }
  function clock() {
    const c = el("div", { className: "clock" });
    c.setAttribute("role", "timer");
    return c;
  }

  /* ---- Dashboard ---- */
  function meter(value) {
    const m = el("div", { className: "meter" });
    m.setAttribute("aria-hidden", "true");
    for (let i = 0; i < 5; i++) {
      const seg = el("i");
      seg.style.setProperty("--on", `${Math.max(0, Math.min(1, (value || 0) - i)) * 100}%`);
      m.append(seg);
    }
    return m;
  }
  function stat(label, value, unit, foot, about) {
    const strong = el("strong", { textContent: value ?? "–" });
    if (value != null && unit) strong.append(el("small", { textContent: unit }));
    return el("div", { className: "card stat" }, el("p", { className: "muted", textContent: label }), strong, ...(about ? [el("p", { className: "muted", textContent: about })] : []), foot);
  }
  function weekStart(d) {
    const s = midnight(d);
    s.setDate(s.getDate() - ((s.getDay() + 6) % 7));
    return s;
  }

  function renderDashboard() {
    const now = new Date(), hour = now.getHours(), name = store.get("name");
    $("today").textContent = now.toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" });
    $("greeting").textContent = (hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening") + (name ? `, ${name}` : "");
    const week = naps.filter((n) => new Date(n.started_at) >= weekStart(now)), last = complete(naps)[0];
    const average = mean(complete(week).map((n) => n.duration_min));
    $("overview").textContent = !naps.length ? "Log your first nap to start seeing what works for you."
      : week.length ? `${plural(week.length, "nap")} this week${average == null ? "." : `, ${length(Math.round(average)).toLowerCase()} on average.`}`
      : `No naps yet this week.${last ? ` Your last was ${dayName(last.started_at)}, ${length(last.duration_min).toLowerCase()}.` : ""}`;

    const nap = running(), due = !nap && naps.find(canRate);
    const banner = (first, text, action) => el("div", { className: "card now" }, el("div", {}, first, el("p", { className: "muted", textContent: text })), action);
    $("head-action").replaceChildren(...(nap ? [] : [startButton()]));
    $("now").replaceChildren(...(nap ? [banner(clock(), `In bed since ${time(nap.started_at)}`, link("I'm awake", "btn primary", "#wake"))]
      : due ? [banner(el("h2", { textContent: `How did ${dayDiff(due.started_at) ? "yesterday" : "this"} evening go?` }), `Rate it to finish logging your ${length(due.duration_min).toLowerCase()} nap.`, eveningLink(due, "Evening check"))]
      : naps[0]?.status === "incomplete" ? [el("p", { className: "notice", textContent: naps[0].ended_at ? "Your last nap ran past 3 hours, so it's left out of your averages." : "Your last nap had no wake check, so it's left out of your averages." })] : []));

    const done = complete(naps), scored = rated(naps);
    const duration = mean(done.map((n) => n.duration_min)), feel = mean(done.map((n) => n.feeling)), work = mean(scored.map((n) => n.productivity));
    const out = naps.filter((n) => n.status === "incomplete").length;
    $("stats").replaceChildren(
      stat("Average nap", duration == null ? null : String(Math.round(duration)), "min", el("p", { className: "muted", textContent: "Time in bed" })),
      stat("Naps recorded", String(naps.length), "", el("p", { className: "muted", textContent: out ? `${out} left out of averages` : "All counted" })),
      stat("Average wake-up", feel?.toFixed(1), "of 5", meter(feel), "How you felt"),
      stat("Average evening", work?.toFixed(1), "of 5", meter(work), "Productivity rating"),
    );
    $("recent").replaceChildren(...(naps.length ? naps.slice(0, 5).map(napRow) : [el("li", { className: "muted", textContent: "Your naps will show up here." })]));
    lengthChart("d", stats.buckets, $("finding"), $("finding-sub"));
    sharedCharts("d", naps, 8);
  }

  function eveningLink(nap, label) {
    const a = link(label, "btn" + (label === "Evening check" ? " primary" : ""), "#evening");
    a.onclick = () => (eveningId = nap.id);
    return a;
  }
  function napRow(n) {
    const row = el("li", { className: "nap" });
    row.append(
      el("b", { className: "len", textContent: n.status === "active" ? "Napping now" : n.duration_min == null ? "Length unknown" : length(n.duration_min) }),
      el("span", { className: "when", textContent: `${dayName(n.started_at)}, ${time(n.started_at)}` }),
    );
    if (n.status === "incomplete") row.append(el("span", { className: "out", textContent: n.ended_at ? "Left out: over 3 hours" : "Left out: no wake check" }));
    if (n.status !== "complete") return row;
    const rate = (value, label) => el("span", { className: "rate" }, el("b", { textContent: value }), el("em", { textContent: label }));
    row.append(
      el("span", { className: "onset", textContent: `Fell asleep: ${(ONSET[n.onset]?.[0] || "not logged").toLowerCase()}` }),
      rate(`${n.feeling}/5`, "Wake-up"),
      n.productivity ? rate(`${n.productivity}/5`, "Evening") : canRate(n) ? el("span", { className: "rate" }, eveningLink(n, "Rate")) : rate("–", "Evening"),
    );
    return row;
  }

  /* ---- Charts ---- */
  function lengthChart(prefix, buckets, title, sub) {
    const counted = buckets.reduce((s, b) => s + b.count, 0);
    const enough = buckets.filter((b) => b.count >= MIN_FOR_PATTERN);
    const top = Math.max(...enough.map((b) => b.avg_productivity));
    const best = enough.length > 1 ? enough.filter((b) => b.avg_productivity === top) : [];
    title.textContent = best.length === 1 ? `Naps ${bucketWords(best[0])} came before your best evenings` : best.length ? "No nap length stands out yet" : "Not enough naps to see a pattern yet";
    sub.textContent = best.length ? `Average evening productivity by minutes in bed, from ${plural(counted, "rated nap")}` : `At least two nap lengths need ${MIN_FOR_PATTERN} rated naps each`;
    drawChart(prefix + "-length", {
      kind: "bar", best: best.length === 1 ? buckets.indexOf(best[0]) : -1,
      labels: buckets.map((b) => [bucketName(b), plural(b.count, "nap")]),
      values: buckets.map((b) => b.avg_productivity),
      tips: buckets.map((b) => [`Naps ${bucketWords(b)}`, b.count ? `${b.avg_productivity.toFixed(1)} of 5, from ${plural(b.count, "nap")}` : "No naps"]),
      empty: "Rate an evening after a nap and it will show up here.",
      caption: prefix === "d" ? "A pattern so far, not proof." : "",
    });
  }
  function sharedCharts(prefix, list, weeks) {
    const done = complete(list);
    const inBucket = (b) => done.filter((n) => n.duration_min >= b.min && n.duration_min < b.max).map((n) => n.feeling);
    const feel = stats.buckets.map(inBucket);
    drawChart(prefix + "-wake", {
      kind: "bar", labels: stats.buckets.map(bucketName), values: feel.map(mean),
      tips: stats.buckets.map((b, i) => [`Naps ${bucketWords(b)}`, feel[i].length ? `Woke at ${mean(feel[i]).toFixed(1)} of 5, from ${plural(feel[i].length, "nap")}` : "No naps"]),
      xTitle: "Minutes in bed", empty: "Finish a nap to see this.",
    });
    const starts = [];
    for (let i = weeks - 1; i >= 0; i--) { const d = weekStart(new Date()); d.setDate(d.getDate() - 7 * i); starts.push(d); }
    const inWeek = (all, i) => all.filter((n) => { const t = new Date(n.started_at); return t >= starts[i] && (!starts[i + 1] || t < starts[i + 1]); });
    const work = starts.map((_, i) => inWeek(rated(list), i).map((n) => n.productivity));
    const count = starts.map((_, i) => inWeek(list, i).length);
    const weekOf = starts.map((d) => `Week of ${shortDate(d)}`);
    drawChart(prefix + "-trend", {
      kind: "line", labels: starts.map(shortDate), values: work.map(mean),
      tips: weekOf.map((w, i) => [w, work[i].length ? `${mean(work[i]).toFixed(1)} of 5, from ${plural(work[i].length, "evening")}` : "No rated evenings"]),
      empty: "Rate an evening to start this trend.",
    });
    drawChart(prefix + "-freq", {
      kind: "bar", whole: true, labels: starts.map(shortDate), values: count,
      tips: weekOf.map((w, i) => [w, plural(count[i], "nap")]), empty: "Log a nap to start this chart.",
    });
  }

  function chips(host, items, current, pick) {
    const focused = host.contains(document.activeElement);
    host.replaceChildren(...items.map(([value, label]) => {
      const b = button(label, "", () => pick(value));
      b.setAttribute("aria-pressed", value === current);
      return b;
    }));
    if (focused) host.querySelector("[aria-pressed=true]").focus();
  }

  function renderAnalytics() {
    chips($("range"), RANGES, range, (v) => { range = v; renderAnalytics(); });
    const from = weekStart(new Date());
    from.setDate(from.getDate() - 7 * (range - 1));
    const list = range ? naps.filter((n) => new Date(n.started_at) >= from) : naps;
    const scored = rated(list), out = list.filter((n) => n.status === "incomplete").length;
    $("a-sub").textContent = `${plural(list.length, "nap")}${out ? `, ${out} left out of averages` : ""}`;
    const buckets = range ? stats.buckets.map((b) => {
      const inside = scored.filter((n) => n.duration_min >= b.min && n.duration_min < b.max);
      return { min: b.min, max: b.max, count: inside.length, avg_productivity: mean(inside.map((n) => n.productivity)) };
    }) : stats.buckets;
    lengthChart("a", buckets, $("a-finding"), $("a-finding-sub"));
    drawChart("a-scatter", {
      kind: "scatter", labels: [], values: scored.map((n) => ({ x: n.duration_min, y: n.productivity })),
      tips: scored.map((n) => [dayName(n.started_at), `${length(n.duration_min)}, evening ${n.productivity} of 5`]),
      xTitle: "Minutes in bed", empty: "Rate an evening after a nap and it will show up here.",
    });
    const keys = Object.keys(ONSET), groups = keys.map((k) => scored.filter((n) => n.onset === k).map((n) => n.productivity));
    drawChart("a-onset", {
      kind: "bar", labels: keys.map((k, i) => [ONSET[k][0], plural(groups[i].length, "nap")]), values: groups.map(mean),
      tips: keys.map((k, i) => [`Fell asleep: ${ONSET[k][0].toLowerCase()}`, groups[i].length ? `${mean(groups[i]).toFixed(1)} of 5, from ${plural(groups[i].length, "nap")}` : "No naps"]),
      empty: "Rate an evening after a nap and it will show up here.",
    });
    const oldest = naps.at(-1);
    const all = oldest ? Math.round((weekStart(new Date()) - weekStart(new Date(oldest.started_at))) / 6048e5) + 1 : 1;
    sharedCharts("a", list, range || Math.min(52, Math.max(8, all)));
  }

  /* ---- History ---- */
  function renderHistory() {
    chips($("filter"), Object.entries(FILTERS), filter, (v) => { filter = v; limit = PAGE; renderHistory(); });
    const list = filter === "rate" ? naps.filter(canRate) : filter === "out" ? naps.filter((n) => n.status === "incomplete") : naps;
    $("h-sub").textContent = `${plural(naps.length, "nap")} logged`;
    const nothing = { all: "Your naps will show up here.", rate: "No evenings waiting for a rating.", out: "No naps left out." }[filter];
    $("history").replaceChildren(...(list.length ? list.slice(0, limit).map(napRow) : [el("li", { className: "muted", textContent: nothing })]));
    $("more").hidden = list.length <= limit;
  }
  $("more").onclick = () => { limit += PAGE; renderHistory(); };

  /* ---- Rating bars and onset cards ---- */
  function option(prefix, name, value, ...kids) {
    return el("label", { className: "opt" }, el("input", { type: "radio", name, value, id: `${prefix}-${name}-${value}` }), ...kids);
  }
  for (const host of document.querySelectorAll("[data-rating]")) {
    const name = host.dataset.rating, bars = el("div", { className: "bars" });
    for (let n = 1; n <= 5; n++) {
      const o = option(host.dataset.prefix, name, n, el("i"), String(n));
      o.style.setProperty("--n", n);
      o.firstChild.setAttribute("aria-label", `${n}, ${WORDS[name][n - 1]}`);
      bars.append(o);
    }
    host.append(bars, el("p", { className: "word" }));
    if ("later" in host.dataset) {
      const o = option(host.dataset.prefix, name, "", el("span", { textContent: "Not yet, I'll rate it later" }));
      o.classList.add("later");
      o.firstChild.defaultChecked = true;
      host.append(o);
    }
  }
  for (const host of document.querySelectorAll("[data-onset]")) {
    host.className = "cards";
    for (const [key, [title, text, path]] of Object.entries(ONSET)) {
      const card = el("span");
      card.innerHTML = `<svg viewBox="0 0 40 26" aria-hidden="true"><path d="${path}"/></svg>`; // fixed drawing
      card.append(el("b", { textContent: title }), el("small", { textContent: text }));
      host.append(option(host.dataset.prefix, "onset", key, card));
    }
  }
  function sayWords(form) {
    for (const host of form.querySelectorAll("[data-rating]")) {
      const value = form.elements[host.dataset.rating].value;
      host.querySelector(".word").textContent = value ? WORDS[host.dataset.rating][value - 1] : "";
    }
  }
  function fill(form, key) {
    if (form.dataset.key !== key) {
      form.reset();
      form.dataset.key = key;
      for (const [name, value] of Object.entries(drafts.get(key))) if (form.elements[name]) form.elements[name].value = value;
    }
    sayWords(form);
  }
  const answers = (form) => Object.fromEntries(new FormData(form));
  for (const form of [$("wake-form"), $("evening-form"), $("add-form")]) {
    form.addEventListener("input", () => { drafts.set(form.dataset.key, answers(form)); sayWords(form); });
  }
  $("add-form").addEventListener("input", () => ($("add-error").textContent = ""));

  /* ---- Log ---- */
  function renderLog() {
    const nap = running();
    const bed = el("div", { className: "bed" + (nap ? " sleeping" : "") }, el("img", { src: "brand/bed.png", alt: "" }), ...["z", "z", "z"].map((z) => el("span", { textContent: z.toUpperCase(), ariaHidden: "true" })));
    const card = $("timer-card");
    if (card.dataset.nap !== String(nap?.id ?? "none")) {
      card.dataset.nap = nap?.id ?? "none";
      card.replaceChildren(bed, ...(nap
        ? [clock(), el("p", { className: "muted", textContent: `In bed since ${time(nap.started_at)}` }), link("I'm awake", "btn primary", "#wake")]
        : [el("h2", { textContent: "Napping now?" }), el("p", { className: "muted", textContent: "Tap start when you lie down." }), startButton()]));
    }
    const today = new Date(), local = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}-${String(today.getDate()).padStart(2, "0")}`;
    $("date").max = local;
    fill($("add-form"), "add");
    if (!$("date").value) $("date").value = local;
    showDuration();
  }
  function showDuration() {
    const d = $("duration");
    $("duration-out").firstChild.textContent = d.value;
    d.style.setProperty("--at", `${((d.value - 1) / 179) * 100}%`);
  }
  $("duration").addEventListener("input", showDuration);
  for (const b of document.querySelectorAll("[data-step]")) {
    b.onclick = () => {
      const d = $("duration"), step = Number(b.dataset.step);
      d.value = step > 0 ? (Math.floor(d.value / 5) + 1) * 5 : (Math.ceil(d.value / 5) - 1) * 5;
      d.dispatchEvent(new Event("input", { bubbles: true }));
    };
  }
  $("add-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const form = e.target, a = answers(form), started = new Date(`${a.date}T${a.time}`), minutes = Number(a.duration);
    const problem = !a.date || !a.time ? "Add the date and time you lay down."
      : !a.feeling ? "Pick how you felt on waking."
      : !a.onset ? "Pick how quickly you fell asleep."
      : +started + minutes * 6e4 > Date.now() ? "That nap would end in the future. Check the time and length." : "";
    $("add-error").textContent = problem;
    if (problem) return;
    const nap = { started_at: started.toISOString(), duration_min: minutes, feeling: Number(a.feeling), onset: a.onset, productivity: a.productivity ? Number(a.productivity) : null };
    act($("add-save"), () => api.add(nap), () => {
      drafts.set("add", {});
      form.dataset.key = "";
      toast("Nap saved.");
      go("dashboard");
    }, (err) => {
      $("add-error").textContent = err.status === 409 ? "That overlaps a nap you already logged."
        : [404, 405].includes(err.status) ? "Your server can't save past naps yet. Nothing was saved." : `${err.message} Nothing was saved.`;
    });
  });

  /* ---- Wake and evening checks ---- */
  function ready(form, save, names) { save.disabled = names.some((n) => !form.elements[n].value); }
  const wakeReady = () => ready($("wake-form"), $("wake-save"), ["feeling", "onset"]);
  const eveningReady = () => ready($("evening-form"), $("evening-save"), ["productivity"]);
  $("wake-form").addEventListener("input", wakeReady);
  $("evening-form").addEventListener("input", eveningReady);

  function renderWake() {
    const nap = running();
    if (!nap) { toast("No nap is running."); return go("log"); }
    fill($("wake-form"), "wake-" + nap.id);
    wakeReady();
  }
  $("wake-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const nap = running(), a = answers(e.target);
    if (nap) act($("wake-save"), () => api.wake(nap.id, Number(a.feeling), a.onset), () => { toast("Nap saved."); go("dashboard"); });
  });

  function renderEvening() {
    const nap = naps.find((n) => n.id === eveningId && canRate(n)) || naps.find(canRate);
    if (!nap) { toast("No nap is waiting for an evening check."); return go("dashboard"); }
    eveningId = nap.id;
    $("evening-q").textContent = dayDiff(nap.started_at) ? "How productive were you yesterday evening?" : "How productive were you this evening?";
    $("evening-sub").textContent = `After your nap at ${time(nap.started_at)}: ${length(nap.duration_min).toLowerCase()} in bed.`;
    fill($("evening-form"), "evening-" + nap.id);
    eveningReady();
  }
  $("evening-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const id = eveningId, rating = Number(answers(e.target).productivity);
    act($("evening-save"), () => api.productivity(id, rating), () => { eveningId = null; toast("Evening saved."); go("dashboard"); });
  });

  /* ---- Settings ---- */
  function renderSettings() {
    if (document.activeElement !== $("name")) $("name").value = store.get("name");
    const sample = isDemo && api.hasSample();
    $("data-text").textContent = !isDemo ? "Your naps are saved on your NapIQ server."
      : sample ? "You're looking at sample naps. Anything you log is saved only in this browser." : "Your naps are saved only in this browser.";
    $("clear").hidden = !sample;
    $("retoken").hidden = isDemo;
    $("copy").disabled = !naps.length;
  }
  $("name").addEventListener("input", (e) => store.set("name", e.target.value.trim()));
  $("clear").onclick = () => { api.clearSample(); toast("Sample naps cleared."); refresh(); };
  $("copy").onclick = async () => {
    const cols = ["started_at", "ended_at", "duration_min", "feeling", "onset", "productivity", "status", "source"];
    const csv = [cols.join(","), ...naps.map((n) => cols.map((c) => n[c] ?? "").join(","))].join("\n");
    try { await navigator.clipboard.writeText(csv); toast(`${plural(naps.length, "nap")} copied.`); } catch { toast("This browser blocked copying."); }
  };
  $("token-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    store.set("token", $("token").value.trim());
    $("token").value = "";
    await refresh();
    if (error?.status === 401) toast("That token wasn't accepted."); else go("dashboard");
  });
  $("retry").onclick = () => { error = null; render(); refresh(); };

  /* ---- Start ---- */
  addEventListener("hashchange", route);
  // A Shortcut may have started or ended a nap while the app was in the background.
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  setInterval(tick, 1000);
  Promise.race([document.fonts?.load("16px Outfit"), new Promise((r) => setTimeout(r, 800))]).finally(refresh); // charts need the font
  route();
}
