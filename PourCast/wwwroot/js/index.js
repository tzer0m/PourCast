import { renderChart } from "/js/chart.js";
import { renderSummary } from "/js/summary.js";
import { initSearch } from "/js/search.js";
import { availableRanges, hoursInRange, columnsForRange } from "/js/range.js";
import { browserZone } from "/js/helpers.js";

const statusElement = document.getElementById("status");

// The week forecast (days and 7 Days) loads straight away; the month forecast only when 30 Days is first picked.
let lastReport = null;
let monthReport = null;
let monthLoading = null;
let lastLocation = null;

// Redraw the chart when the window is resized.
let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (lastReport) render(); }, 150);
});

// Range chips: Today, Tomorrow, the next few days and 7 Days. The selected range is kept in the URL.
const rangesElement = document.getElementById("ranges");
let selectedRange = new URL(window.location.href).searchParams.get("range") ?? "today";

// Close the range dropdown when tapping anywhere outside it (pointer events rather than focus, as Safari doesn't focus tapped buttons).
let closeRangeMenu = () => {};
document.addEventListener("pointerdown", e => closeRangeMenu(e.target));

// Keeps the selected range in the URL.
function saveRange(key) {
  const url = new URL(window.location.href);
  if (key === "today") url.searchParams.delete("range"); else url.searchParams.set("range", key);
  history.replaceState(null, "", url);
}

function selectRange(key, entry = null) {
  selectedRange = key;
  saveRange(key);
  render(entry);
}

// Single days are shown one at a time. Holds the day ranges and which is showing, or null for the 7 and 30 day views.
const scrollElement = document.getElementById("strip-scroll");
let dayView = null;

// The bar right above the chart naming the day on show, with buttons to step between days.
const dayBarElement = document.getElementById("day-bar");
const dayTitleElement = document.getElementById("day-title");
const dayPreviousElement = document.getElementById("day-previous");
const dayNextElement = document.getElementById("day-next");
dayPreviousElement.addEventListener("click", () => stepDay(-1));
dayNextElement.addEventListener("click", () => stepDay(1));

// Moves to the next or previous day, opening it at the edge it was reached from so it reads on from where the last one ended.
function stepDay(direction) {
  const next = dayView?.ranges[dayView.index + direction];
  if (next) selectRange(next.key, direction > 0 ? "start" : "end");
}

function scrollChart(left) {
  scrollElement.scrollTo({ left });
}

const isPhone = () => window.matchMedia("(max-width: 900px)").matches;
const atStart = () => scrollElement.scrollLeft <= 1;
const atEnd = () => scrollElement.scrollLeft >= scrollElement.scrollWidth - scrollElement.clientWidth - 1;

// A day scrolls freely within itself but stops at its edges. A further swipe or drag past an edge, from a gesture that
// started there, moves to the next or previous day.
const edgePush = 60;
function pushedPastEdge(edges, dx, dy) {
  if (!dayView || Math.abs(dx) < edgePush || Math.abs(dx) < Math.abs(dy) * 1.5) return;
  if (dx < 0 && edges.atEnd && atEnd()) stepDay(1);
  else if (dx > 0 && edges.atStart && atStart()) stepDay(-1);
}

let touch = null;
scrollElement.addEventListener("touchstart", e => {
  touch = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, atStart: atStart(), atEnd: atEnd() } : null;
}, { passive: true });
scrollElement.addEventListener("touchend", e => {
  if (!touch) return;
  const start = touch;
  touch = null;
  pushedPastEdge(start, e.changedTouches[0].clientX - start.x, e.changedTouches[0].clientY - start.y);
}, { passive: true });

// Mouse drag to scroll the chart, like swiping on a touch screen.
let drag = null;
scrollElement.addEventListener("pointerdown", e => {
  if (e.pointerType !== "mouse" || e.button !== 0 || (!dayView && scrollElement.scrollWidth <= scrollElement.clientWidth)) return;
  drag = { x: e.clientX, y: e.clientY, left: scrollElement.scrollLeft, atStart: atStart(), atEnd: atEnd() };
  scrollElement.setPointerCapture(e.pointerId);
  scrollElement.classList.add("strip-scroll-dragging");
});
scrollElement.addEventListener("pointermove", e => {
  if (drag) scrollElement.scrollLeft = drag.left - (e.clientX - drag.x);
});
const endDrag = () => {
  drag = null;
  scrollElement.classList.remove("strip-scroll-dragging");
};
scrollElement.addEventListener("pointerup", e => {
  const start = drag;
  endDrag();
  if (start) pushedPastEdge(start, e.clientX - start.x, e.clientY - start.y);
});
scrollElement.addEventListener("pointercancel", endDrag);
// Stops the browser dragging the condition icons as images instead.
scrollElement.addEventListener("dragstart", e => e.preventDefault());

// The wheel scrolls the day sideways (on wide screens the page doesn't scroll, so a normal wheel does too), and past an edge moves day.
// A flick keeps sending wheel events as it slows, so a gesture that scrolled or already moved day can't move day again until the wheel rests.
const wheel = { total: 0, last: 0, done: false };
scrollElement.addEventListener("wheel", e => {
  if (!dayView) return;
  const horizontal = Math.abs(e.deltaX) >= Math.abs(e.deltaY);
  if (!horizontal && isPhone()) return;
  e.preventDefault();
  const delta = (horizontal ? e.deltaX : e.deltaY) * (e.deltaMode === 1 ? 16 : 1);
  const now = performance.now();
  if (now - wheel.last > 250) Object.assign(wheel, { total: 0, done: false });
  wheel.last = now;
  if ((delta > 0 && !atEnd()) || (delta < 0 && !atStart())) {
    scrollElement.scrollLeft += delta;
    wheel.done = true;
    return;
  }
  if (wheel.done) return;
  wheel.total += delta;
  if (Math.abs(wheel.total) >= 100) {
    wheel.done = true;
    stepDay(wheel.total > 0 ? 1 : -1);
  }
}, { passive: false });

// The arrow keys step between days, unless typing in a box.
document.addEventListener("keydown", e => {
  if (!dayView || e.altKey || e.ctrlKey || e.metaKey || e.target.closest("input, textarea, select")) return;
  if (e.key === "ArrowLeft") stepDay(-1);
  else if (e.key === "ArrowRight") stepDay(1);
});

// Source list at the bottom: a tick if the source fed this view, a cross if it failed or isn't used for it.
const sourcesElement = document.getElementById("sources");
const rangeNames = { Week: "Days and 7 Days", Month: "30 Days" };

function renderSources(sources) {
  sourcesElement.replaceChildren();
  // The title links to the accuracy scores.
  sourcesElement.appendChild(Object.assign(document.createElement("a"), { className: "sources-title", href: "/scores", textContent: "Sources", title: "Forecast Accuracy" }));
  // Busiest first by share of the daily limit; sources without a limit go last.
  const usageShare = source => source.dailyLimit ? source.callsToday / source.dailyLimit : -1;
  [...sources].sort((a, b) => usageShare(b) - usageShare(a) || a.source.localeCompare(b.source)).forEach(source => {
    const item = document.createElement("span");
    item.className = `source source-${source.status === "Used" ? "used" : source.status === "Failed" || source.status === "LimitReached" || source.status === "RateLimited" ? "failed" : "not-used"}`;
    item.appendChild(Object.assign(document.createElement("span"), { className: "source-icon", textContent: source.status === "Used" ? "✓" : "✗" }));
    item.appendChild(document.createTextNode(source.source));
    // Today's usage against the daily limit, e.g. "12%".
    const usage = source.dailyLimit ? `${source.callsToday} of ${source.dailyLimit} calls today` : `${source.callsToday} calls today, no limit`;
    if (source.dailyLimit) {
      const percent = Math.round(source.callsToday / source.dailyLimit * 100);
      item.appendChild(Object.assign(document.createElement("span"), { className: percent >= 90 ? "source-usage source-usage-high" : "source-usage", textContent: `${percent}%` }));
    }
    const ranges = source.ranges.map(r => rangeNames[r] ?? r).join(", ");
    const state = source.status === "Used" ? `Used for this view (${ranges})` : source.status === "Failed" ? `Failed: ${source.error}` : source.status === "LimitReached" ? "Daily limit reached" : source.status === "RateLimited" ? source.error : `Not used for this view (only ${ranges})`;
    // Values dropped as outliers, e.g. "Excluded 14 values: Humidity 10, Rain 4".
    const metricNames = { Temperature: "Temp", FeelsLike: "Feels Like", Humidity: "Humidity", WindSpeed: "Wind", WindGust: "Gusts", Precipitation: "Rain", PrecipitationProbability: "Rain Chance", UvIndex: "UV", UvIndexClearSky: "Clear Sky UV" };
    const excluded = Object.entries(source.exclusions ?? {}).sort((a, b) => b[1] - a[1]);
    const total = excluded.reduce((sum, [, count]) => sum + count, 0);
    const exclusionText = total > 0 ? `\nExcluded ${total} values: ${excluded.map(([metric, count]) => `${metricNames[metric] ?? metric} ${count}`).join(", ")}` : "";
    const scoreText = source.score !== null && source.score !== undefined ? `\nAccuracy Score ${Math.round(source.score)}` : "";
    item.title = `${state}\n${usage}${scoreText}${exclusionText}`;
    sourcesElement.appendChild(item);
  });
  sourcesElement.hidden = false;
}

// Fetches the 30 day forecast for the current place, once.
function loadMonth() {
  if (!monthLoading) {
    const location = lastLocation;
    const { latitude, longitude, zone } = location;
    monthLoading = fetch(`?handler=forecast&latitude=${latitude}&longitude=${longitude}&range=month&timeZone=${encodeURIComponent(zone)}`).then(response => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json();
    }).then(report => {
      // Ignore a late response if the place has changed since.
      if (location !== lastLocation) return;
      monthReport = report;
      render();
    }).catch(error => {
      monthLoading = null;
      statusElement.hidden = false;
      statusElement.textContent = `Couldn't load the 30 day forecast (${error.message}).`;
    });
  }
}

// Draws the selected range. For a single day, entry says where to open it: "start", "end", or by default the current hour today and the start otherwise.
function render(entry = null) {
  const ranges = availableRanges(lastReport.hourly, lastLocation.zone);
  const range = ranges.find(r => r.key === selectedRange) ?? ranges[0];
  selectedRange = range.key;
  // Chips for wide screens and a custom dropdown for phones; CSS shows whichever fits.
  rangesElement.replaceChildren();
  const menu = document.createElement("div");
  menu.className = "range-menu";
  const button = document.createElement("button");
  button.type = "button";
  button.className = "range-menu-button";
  button.setAttribute("aria-haspopup", "listbox");
  button.setAttribute("aria-expanded", "false");
  const menuLabel = Object.assign(document.createElement("span"), { textContent: range.label });
  button.appendChild(menuLabel);
  button.insertAdjacentHTML("beforeend", '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6" /></svg>');
  const list = document.createElement("ul");
  list.className = "range-menu-list";
  list.setAttribute("role", "listbox");
  list.hidden = true;
  const setMenuOpen = open => {
    list.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    menu.classList.toggle("range-menu-open", open);
  };
  button.addEventListener("click", () => setMenuOpen(list.hidden));
  closeRangeMenu = target => { if (!menu.contains(target)) setMenuOpen(false); };
  menu.addEventListener("keydown", e => { if (e.key === "Escape") { setMenuOpen(false); button.focus(); } });
  ranges.forEach(r => {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = r.key === range.key ? "range-chip range-chip-selected" : "range-chip";
    chip.textContent = r.label;
    chip.addEventListener("click", () => selectRange(r.key));
    rangesElement.appendChild(chip);
    const item = document.createElement("li");
    const option = document.createElement("button");
    option.type = "button";
    option.className = r.key === range.key ? "range-menu-option range-menu-option-selected" : "range-menu-option";
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", String(r.key === range.key));
    option.textContent = r.label;
    option.addEventListener("click", () => selectRange(r.key));
    item.appendChild(option);
    list.appendChild(item);
  });
  menu.appendChild(button);
  menu.appendChild(list);
  rangesElement.appendChild(menu);
  dayView = null;
  dayBarElement.hidden = range.stepHours !== 1;
  const report = range.source === "Month" ? monthReport : lastReport;
  if (!report) {
    statusElement.hidden = false;
    statusElement.textContent = "Loading 30 Day Forecast…";
    loadMonth();
    return;
  }
  // Hide any loading message before drawing, as the chart sizes itself to the space left on the page.
  statusElement.hidden = true;
  renderSources(report.sources);
  renderSummary(hoursInRange(report.hourly, range), report.daylight, range, lastLocation.zone);
  if (range.stepHours === 1) {
    renderDay(report, ranges.filter(r => r.stepHours === 1), range, entry);
    return;
  }
  const chart = renderChart(columnsForRange(report, range), report.daylight, range.stepHours, lastLocation.zone);
  if (!chart) {
    statusElement.hidden = false;
    statusElement.textContent = "No forecast data available for this range.";
    return;
  }
  scrollChart(chart.nowIndex >= 0 ? chart.nowIndex * chart.columnWidth : 0);
}

// Draws a single day. Wide screens fit the whole day; phones keep columns readable, so the day scrolls within itself.
function renderDay(report, days, range, entry) {
  const index = days.findIndex(d => d.key === range.key);
  showDayTitle(range, index, days.length);
  const columns = hoursInRange(report.hourly, range);
  const chart = renderChart(columns, report.daylight, 1, lastLocation.zone, () => isPhone() ? 24 : Math.max(24, columns.length));
  if (!chart) {
    statusElement.hidden = false;
    statusElement.textContent = "No forecast data available for this range.";
    return;
  }
  dayView = { ranges: days, index };
  const left = entry === "end" ? scrollElement.scrollWidth : entry === "start" ? 0 : chart.nowIndex >= 0 ? chart.nowIndex * chart.columnWidth : 0;
  scrollChart(left);
}

// Names the day above the chart, e.g. "Tomorrow · Tuesday 9 December", and only enables the buttons that have a day to go to.
function showDayTitle(range, index, count) {
  const date = range.start.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: lastLocation.zone });
  const relative = range.key === "today" ? "Today" : index === 1 ? "Tomorrow" : null;
  dayTitleElement.replaceChildren();
  if (relative) {
    dayTitleElement.appendChild(document.createTextNode(relative));
    dayTitleElement.appendChild(Object.assign(document.createElement("span"), { className: "day-title-date", textContent: date }));
  } else {
    dayTitleElement.textContent = date;
  }
  dayPreviousElement.disabled = index <= 0;
  dayNextElement.disabled = index >= count - 1;
}

// Current place, kept in the URL so it can be bookmarked.
const placeNameElement = document.getElementById("place-name");
const placeDetailElement = document.getElementById("place-detail");

function showPlace(name, detail) {
  placeNameElement.textContent = name;
  placeDetailElement.textContent = detail ?? "";
  document.title = `${name} - PourCast`;
}

function savePlace(place) {
  const url = new URL(window.location.href);
  url.searchParams.set("lat", place.latitude.toFixed(4));
  url.searchParams.set("lon", place.longitude.toFixed(4));
  url.searchParams.set("name", place.name);
  if (place.detail) url.searchParams.set("detail", place.detail); else url.searchParams.delete("detail");
  url.searchParams.set("tz", place.zone);
  history.replaceState(null, "", url);
}

// Loads the forecast for a place. Its time zone decides where days start; the browser's is used if it isn't known.
async function load(latitude, longitude, name, detail, zone = browserZone) {
  try { new Intl.DateTimeFormat("en-GB", { timeZone: zone }); } catch { zone = browserZone; }
  statusElement.hidden = false;
  statusElement.textContent = "Loading Forecast…";
  if (name) showPlace(name, detail);
  try {
    const response = await fetch(`?handler=forecast&latitude=${latitude}&longitude=${longitude}&timeZone=${encodeURIComponent(zone)}`);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const report = await response.json();
    statusElement.hidden = true;
    lastReport = report;
    lastLocation = { latitude, longitude, zone };
    monthReport = null;
    monthLoading = null;
    if (!name) {
      showPlace(report.locationName ?? `${latitude.toFixed(2)}, ${longitude.toFixed(2)}`, "Current Location");
    }
    savePlace({ latitude, longitude, zone, name: placeNameElement.textContent, detail: placeDetailElement.textContent });
    document.getElementById("dashboard").hidden = false;
    render();
  } catch (error) {
    statusElement.hidden = false;
    statusElement.textContent = `Couldn't load the forecast (${error.message}).`;
  }
}

function locate() {
  if (!("geolocation" in navigator)) {
    statusElement.textContent = "Your browser doesn't support location. Search for a place instead.";
    return;
  }
  statusElement.hidden = false;
  statusElement.textContent = "Finding Your Location…";
  navigator.geolocation.getCurrentPosition(p => load(p.coords.latitude, p.coords.longitude), e => { statusElement.textContent = `Couldn't get your location (${e.message}). Search for a place instead.`; }, { timeout: 10000, maximumAge: 600000 });
}

initSearch(place => load(place.latitude, place.longitude, place.name, [place.region, place.country].filter(Boolean).join(", "), place.timeZone ?? undefined));
document.getElementById("locate").addEventListener("click", locate);

// Start from the place in the URL if there is one, otherwise the browser location.
const startUrl = new URL(window.location.href);
const startLatitude = parseFloat(startUrl.searchParams.get("lat"));
const startLongitude = parseFloat(startUrl.searchParams.get("lon"));
if (!Number.isNaN(startLatitude) && !Number.isNaN(startLongitude)) {
  load(startLatitude, startLongitude, startUrl.searchParams.get("name") ?? undefined, startUrl.searchParams.get("detail") ?? undefined, startUrl.searchParams.get("tz") ?? undefined);
} else {
  locate();
}
