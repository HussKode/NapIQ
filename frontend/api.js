// NapIQ data access. Both clients return the same shapes; see ../README.md.
"use strict";

const MAX_NAP_MIN = 180;
const BUCKETS = [[0, 15], [15, 25], [25, 35], [35, 60], [60, 90], [90, 181]];

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

/* ---- Live: the FastAPI backend ---- */
const liveApi = (() => {
  async function call(method, path, body) {
    const headers = {};
    let token = null;
    try { token = localStorage.getItem("napiq-token"); } catch {}
    if (token) headers.Authorization = "Bearer " + token;
    if (body) headers["Content-Type"] = "application/json";
    let res;
    try {
      res = await fetch(path, { method, headers, body: body && JSON.stringify(body), cache: "no-store" });
    } catch {
      throw new ApiError(0, "Can't reach the NapIQ server.");
    }
    if (!res.ok) throw new ApiError(res.status, "The server answered with an error (" + res.status + ").");
    return res.json();
  }
  const id = (v) => encodeURIComponent(v);
  return {
    list: () => call("GET", "/naps"),
    stats: () => call("GET", "/naps/stats"),
    start: () => call("POST", "/naps/start"),
    wake: (nap, feeling, onset) => call("POST", `/naps/${id(nap)}/wake`, { feeling, onset }),
    productivity: (nap, rating) => call("POST", `/naps/${id(nap)}/productivity`, { rating }),
    add: (nap) => call("POST", "/naps", nap),
  };
})();

/* ---- Demo: the same rules, kept in this browser ---- */
const demoApi = (() => {
  const KEY = "napiq-demo-v1";
  let memory = null; // used when storage is blocked

  // [school days ago, start, minutes in bed or null, feeling, onset, productivity]
  const SAMPLE = [
    [1, "15:42", 27, 4, "fast", 4], [2, "16:05", 48, 2, "slow", 2], [3, "15:38", 22, 4, "fast", 4],
    [4, "15:50", null], [5, "15:35", 31, 5, "fast", 5], [6, "16:20", 74, 2, "fast", 2],
    [7, "15:44", 18, 3, "slow", 4], [8, "15:52", 29, 4, "fast", 4], [10, "16:10", 12, 3, "not_really", 3],
    [11, "15:40", 41, 3, "fast", 3], [12, "15:47", 214, 1, "fast", 1], [13, "15:36", 24, 4, "slow", 3],
    [14, "15:58", 33, 4, "fast", 5], [16, "16:15", 82, 1, "fast", 3], [17, "15:41", 10, 2, "not_really", 3],
    [18, "15:49", 55, 2, "slow", 3], [19, "15:39", 26, 5, "fast", 4], [22, "15:45", 19, 4, "fast", 3],
    [23, "16:02", 96, 2, "fast", 2], [24, "15:37", 30, 4, "slow", 4], [26, "15:55", 44, 3, "fast", 3],
    [28, "15:43", 14, 3, "not_really", 2], [29, "15:48", 28, 4, "fast", 5], [31, "16:08", 63, 2, "slow", 2],
    [32, "15:40", 21, 3, "fast", 4], [34, "15:51", 105, 1, "fast", 1], [36, "15:46", 38, 3, "slow", 3],
    [37, "15:38", 16, 3, "fast", 3], [39, "15:57", 52, 2, "fast", 3],
  ];
  const FIRST_REAL_ID = 100; // sample naps sit below this
  const SAMPLE_VERSION = 2;

  function sampleRows() {
    const day = new Date(), rows = [];
    let back = 0;
    for (const [ago, start, min, feeling, onset, productivity] of SAMPLE) {
      while (back < ago) { day.setDate(day.getDate() - 1); if (day.getDay() % 6) back++; }
      const [h, m] = start.split(":");
      const from = new Date(day); from.setHours(h, m, 0, 0);
      rows.push({
        id: FIRST_REAL_ID - ago, started_at: from.toISOString(),
        ended_at: min ? new Date(+from + min * 6e4).toISOString() : null,
        feeling: feeling ?? null, onset: onset ?? null, productivity: productivity ?? null, source: "timer",
      });
    }
    return rows;
  }
  function load() {
    if (memory) return memory;
    try { memory = JSON.parse(localStorage.getItem(KEY)); } catch {}
    memory ??= { sample: true, version: 0, rows: [] };
    if (memory.sample && memory.version !== SAMPLE_VERSION) { // new samples, same real naps
      memory.rows = [...sampleRows(), ...memory.rows.filter((r) => r.id >= FIRST_REAL_ID)];
      memory.version = SAMPLE_VERSION;
    }
    return memory;
  }
  function save(data) {
    memory = data;
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch {}
  }
  function view(row) {
    const open = !row.ended_at;
    const minutes = Math.floor(((open ? Date.now() : Date.parse(row.ended_at)) - Date.parse(row.started_at)) / 6e4);
    const superseded = open && load().rows.some((r) => r.started_at > row.started_at);
    const bad = minutes > MAX_NAP_MIN || superseded;
    return { source: "timer", ...row, duration_min: open ? null : minutes, status: bad ? "incomplete" : open ? "active" : "complete" };
  }
  function insert(row) {
    const data = load();
    row = { id: Math.max(FIRST_REAL_ID - 1, ...data.rows.map((r) => r.id)) + 1, ...row };
    data.rows.push(row);
    save(data);
    return view(row);
  }
  const all = () => load().rows.map(view).sort((a, b) => (a.started_at < b.started_at ? 1 : -1));
  function edit(id, check, patch) {
    const data = load(), row = data.rows.find((r) => r.id === id);
    if (!row) throw new ApiError(404, "That nap doesn't exist.");
    if (!check(view(row))) throw new ApiError(409, "That nap was already updated.");
    Object.assign(row, patch);
    save(data);
    return view(row);
  }

  return {
    async list() { return all(); },
    async stats() {
      const naps = all(), used = naps.filter((n) => n.status === "complete" && n.productivity);
      const mean = (list) => (list.length ? list.reduce((s, n) => s + n.productivity, 0) / list.length : null);
      return {
        buckets: BUCKETS.map(([min, max]) => {
          const inside = used.filter((n) => n.duration_min >= min && n.duration_min < max);
          return { min, max, count: inside.length, avg_productivity: mean(inside) };
        }),
        counted: used.length,
        incomplete: naps.filter((n) => n.status === "incomplete").length,
      };
    },
    async start() {
      const running = all().find((n) => n.status === "active");
      if (running) return running;
      return insert({ started_at: new Date().toISOString(), ended_at: null, feeling: null, onset: null, productivity: null, source: "timer" });
    },
    async wake(id, feeling, onset) {
      return edit(id, (n) => n.status === "active", { feeling, onset, ended_at: new Date().toISOString() });
    },
    async productivity(id, rating) {
      return edit(id, (n) => n.status === "complete" && !n.productivity, { productivity: rating });
    },
    async add({ started_at, duration_min, feeling, onset, productivity }) {
      const from = Date.parse(started_at), to = from + duration_min * 6e4;
      if (to > Date.now()) throw new ApiError(422, "That nap ends in the future.");
      const clash = all().some((n) => (n.ended_at || n.status === "active") && from < (n.ended_at ? Date.parse(n.ended_at) : Date.now()) && to > Date.parse(n.started_at));
      if (clash) throw new ApiError(409, "That overlaps a nap you already logged.");
      return insert({ started_at: new Date(from).toISOString(), ended_at: new Date(to).toISOString(), feeling, onset, productivity, source: "manual" });
    },
    hasSample: () => load().sample,
    clearSample() { save({ sample: false, rows: load().rows.filter((r) => r.id >= FIRST_REAL_ID) }); },
  };
})();

const isDemo = window.NAPIQ?.mode !== "live";
const api = isDemo ? demoApi : liveApi;
