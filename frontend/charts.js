// Every NapIQ chart goes through drawChart, so they all share one look.
"use strict";
const drawChart = (() => {
  const BRIGHT = "#a855f7", PURPLE = "#7c3aed", LAVENDER = "#c4b5fd", GREY = "#a1a1aa", LINE = "#29292e", CARD = "#141416";
  const live = new Map(); // canvas host -> { chart, signature }
  const calm = matchMedia("(prefers-reduced-motion: reduce)");

  const fade = (from, to) => ({ chart }) => {
    const area = chart.chartArea;
    if (!area) return from;
    const g = chart.ctx.createLinearGradient(0, area.top, 0, area.bottom);
    g.addColorStop(0, from);
    g.addColorStop(1, to);
    return g;
  };
  const bar = fade(BRIGHT, "#5b21b6"), barBest = fade("#ddd6fe", BRIGHT), area = fade("rgba(168,85,247,.38)", "rgba(168,85,247,0)");

  const valueLabels = {
    id: "valueLabels",
    afterDatasetsDraw(c, _, opts) {
      if (!opts.on) return;
      const { ctx } = c;
      ctx.save();
      ctx.font = "600 15px Outfit, system-ui, sans-serif";
      ctx.fillStyle = "#fff";
      ctx.textAlign = "center";
      c.getDatasetMeta(0).data.forEach((b, i) => {
        const v = c.data.datasets[0].data[i];
        if (v != null) ctx.fillText(v.toFixed(1), b.x, b.y - 8);
      });
      ctx.restore();
    },
  };

  /* spec: { kind: "bar" | "line" | "scatter", labels, values, tips, best, whole, xTitle, columns, empty, caption } */
  return function draw(id, spec) {
    const host = document.querySelector(`[data-chart="${id}"]`);
    const signature = JSON.stringify(spec);
    const old = live.get(id);
    if (old?.signature === signature) return;
    old?.chart?.destroy();
    host.querySelectorAll(".plot,.cap,.sr").forEach((n) => n.remove());

    const plot = document.createElement("div");
    plot.className = "plot";
    host.append(plot);
    if (!spec.values.some((v) => v != null && v !== 0)) {
      const none = document.createElement("div");
      none.className = "none";
      none.textContent = spec.empty;
      plot.append(none);
      live.set(id, { signature });
      return;
    }
    const canvas = document.createElement("canvas");
    canvas.setAttribute("role", "img");
    canvas.setAttribute("aria-label", `${host.querySelector("h2").textContent}. The numbers are in the table that follows.`);
    plot.append(canvas);
    if (spec.caption) {
      const cap = document.createElement("p");
      cap.className = "cap";
      cap.textContent = spec.caption;
      host.append(cap);
    }
    host.append(table(spec));
    if (!window.Chart) return;

    const scatter = spec.kind === "scatter", line = spec.kind === "line";
    const text = { color: GREY, font: { family: "Outfit, system-ui, sans-serif", size: 13 } };
    const dataset = {
      bar: { backgroundColor: (c) => (c.dataIndex === spec.best ? barBest(c) : bar(c)), hoverBackgroundColor: barBest, borderRadius: { topLeft: 6, topRight: 6 }, maxBarThickness: 56, categoryPercentage: 0.8, barPercentage: 0.9 },
      line: { borderColor: LAVENDER, borderWidth: 2, backgroundColor: area, fill: true, tension: 0.3, pointRadius: 4, pointHoverRadius: 6, pointBackgroundColor: LAVENDER, pointBorderColor: CARD, pointBorderWidth: 2 },
      scatter: { backgroundColor: "rgba(168,85,247,.75)", hoverBackgroundColor: LAVENDER, borderColor: CARD, borderWidth: 2, pointRadius: 7, pointHoverRadius: 9, pointHitRadius: 12 },
    }[spec.kind];
    const top = spec.whole ? Math.max(4, ...spec.values) : 5;
    const chart = new Chart(canvas, {
      type: spec.kind,
      data: { labels: spec.labels, datasets: [{ data: spec.values, ...dataset }] },
      plugins: [valueLabels],
      options: {
        maintainAspectRatio: false,
        animation: calm.matches ? false : { duration: 650, easing: "easeOutCubic" },
        layout: { padding: { top: spec.kind === "bar" && !spec.whole ? 24 : 10, right: scatter ? 8 : 0 } },
        interaction: scatter ? { mode: "nearest", intersect: true } : { mode: "index", intersect: false },
        scales: {
          y: { min: scatter ? 0.5 : 0, max: scatter ? 5.5 : top, afterBuildTicks: scatter ? (a) => (a.ticks = [1, 2, 3, 4, 5].map((value) => ({ value }))) : undefined, ticks: { ...text, stepSize: 1, precision: 0 }, grid: { color: LINE }, border: { display: false } },
          x: { ...(scatter ? { min: 0 } : {}), title: { display: Boolean(spec.xTitle), text: spec.xTitle, ...text }, ticks: { ...text, maxRotation: 0, autoSkip: spec.kind !== "bar" || Boolean(spec.whole), autoSkipPadding: 12 }, grid: { display: false }, border: { color: "#414149" } },
        },
        plugins: {
          legend: { display: false },
          valueLabels: { on: spec.kind === "bar" && !spec.whole },
          tooltip: {
            displayColors: false, backgroundColor: "#1d1d21", borderColor: "#414149", borderWidth: 1, cornerRadius: 10, padding: 12,
            titleColor: "#fff", bodyColor: LAVENDER, titleFont: { family: text.font.family, size: 14, weight: 600 }, bodyFont: { family: text.font.family, size: 14 },
            callbacks: { title: ([t]) => (t ? spec.tips[t.dataIndex][0] : ""), label: (t) => spec.tips[t.dataIndex][1] },
          },
        },
      },
    });
    live.set(id, { chart, signature });
  };

  // The same numbers for screen readers.
  function table(spec) {
    const wrap = document.createElement("div"), t = document.createElement("table");
    wrap.className = "sr";
    spec.tips.forEach(([name, value], i) => {
      if (spec.values[i] == null) return;
      const row = t.insertRow();
      row.insertCell().textContent = name;
      row.insertCell().textContent = value;
    });
    wrap.append(t);
    return wrap;
  }
})();
