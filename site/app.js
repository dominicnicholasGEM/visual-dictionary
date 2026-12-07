/* Visual Dictionary – a dependency-free single-page app (plus Leaflet for maps).
 * No imagery is stored: every example is a location shown on live imagery
 * (Google or Esri, chosen in config.js).
 * Reads data/catalog.json (written by scripts/build.py) and renders:
 *   #/               browse all examples (cards with live satellite covers)
 *   #/index          A–Z dictionary index of infrastructure types
 *   #/categories     types grouped by category
 *   #/map            every example on one world map
 *   #/type/<id>      one dictionary entry: definition, visual cues, live map, examples
 *   #/example/<id>   one example: full interactive map and details
 *   #/add            add a new example: frame it on the map, fill in details, submit
 *   #/add?edit=<id>  propose changes to an existing example (same form, prefilled)
 *   #/identifier     results of the NAIP identifier test (scripts/identify.py)
 *   #/area           area search: review candidates found in a bounding box (scripts/search.py)
 *   #/about          how to use and contribute
 */
(function () {
  "use strict";

  // ---------- settings ----------
  // Configured in config.js (window.VD_CONFIG). These are the defaults.
  const CFG = Object.assign({ repo: "YOUR-ORG/visual-dictionary", imagery: "esri", googleMapsApiKey: "", esriApiKey: "" },
    window.VD_CONFIG || {});
  // GitHub repository that receives new examples submitted from the #/add page.
  const REPO = CFG.repo;

  // Imagery is streamed at view time and shown with the provider's credit line.
  // Nothing is downloaded or redistributed. The provider is CFG.imagery
  // ("google" or "esri"); ?imagery=esri|google in the address overrides it.
  const requested = (() => {
    const q = new URLSearchParams(location.search).get("imagery");
    return String(q || CFG.imagery || "esri").toLowerCase();
  })();

  // Esri World Imagery: the default, and the fallback when Google is unavailable.
  const ESRI_API_KEY = CFG.esriApiKey || "";
  const ESRI_BASE = ESRI_API_KEY
    ? "https://ibasemaps-api.arcgis.com/arcgis/rest/services/"
    : "https://server.arcgisonline.com/ArcGIS/rest/services/";
  const KEY_QS = ESRI_API_KEY ? "?token=" + ESRI_API_KEY : "";
  const IMAGERY = {
    url: ESRI_BASE + "World_Imagery/MapServer/tile/{z}/{y}/{x}" + KEY_QS,
    attribution: "Imagery © Esri, Maxar, Earthstar Geographics, and the GIS User Community",
    short: "© Esri, Maxar",
  };
  const LABELS_URL = ESRI_BASE + "Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}" + KEY_QS;

  // Google satellite imagery through the Map Tiles API (needs CFG.googleMapsApiKey).
  const GOOGLE_MAPS_API_KEY = CFG.googleMapsApiKey || "";
  const GOOGLE_TILES = "https://tile.googleapis.com/v1/2dtiles/{z}/{x}/{y}";
  const google = { session: "", labels: "" };
  const providerName = () => (google.session ? "Google" : "Esri");
  // Why Google was asked for but isn't in use ("" when that doesn't apply).
  let fallbackReason = "";

  // Column order of data/catalog.csv (used by the #/add page).
  const CSV_COLUMNS = ["id", "title", "infra_type", "latitude", "longitude", "zoom", "country", "region",
    "facility_name", "gem_id", "reference_url", "description", "cover", "contributor", "tags", "status",
    "source_id", "source_date", "imagery_date", "coordinates_precision", "confidence"];
  // Column order of data/taxonomy.csv (used by the #/edit-type page).
  const TYPE_COLUMNS = ["type_id", "name", "category", "gem_trackers", "also_called", "description", "visual_cues", "parent_type"];

  const state = {
    data: null,
    typeById: {},
    catById: {},
    exById: {},
    trackerById: {},
    query: "",
    cats: new Set(),
    country: "",
    tracker: "",
    mapType: "",
    mapContinent: "",
    sort: "type",
    filtersOpen: !window.matchMedia("(max-width: 860px)").matches,
    labels: false,
  };
  try { state.labels = localStorage.getItem("vd-labels") === "1"; } catch (e) { /* ignore */ }

  const main = document.getElementById("main");
  const search = document.getElementById("search");
  let maps = [];
  let observer = null;
  let cleanup = [];

  // ---------- helpers ----------
  const esc = (s) =>
    String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[c]));
  const norm = (s) =>
    String(s || "").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "")
      .replace(/ł/g, "l").replace(/ø/g, "o").replace(/đ/g, "d").replace(/ß/g, "ss").replace(/æ/g, "ae");
  const plural = (n, word) => n + " " + word + (n === 1 ? "" : "s");
  // A type name inside a sentence: lowercased, except acronyms (LNG, FSRU…), with "a" or "an".
  const typeLabel = (name) => (/^[A-Z]{2}/.test(name) ? name : name.charAt(0).toLowerCase() + name.slice(1));
  const withArticle = (name) => {
    const s = typeLabel(name);
    const an = /^[A-Z]{2}/.test(s) ? /^[AEFHILMNORSX]/.test(s) : /^[aeiou]/i.test(s);
    return (an ? "an " : "a ") + s;
  };
  const store = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } },
  };

  // ---------- admin sign-in ----------
  // Editing is limited to admins: people with write access (or more) to REPO on GitHub.
  // An admin signs in with a read-only GitHub token, which only tells the site who they are; the
  // site asks GitHub for their role and shows the Edit and Restore buttons to admins. The approval
  // workflow checks the same role before it applies an edit, so hiding the buttons isn't the only
  // guard. Later, registered users could pass canEdit() too, with their edits waiting for approval.
  const AUTH_KEY = "vd-auth";
  const ADMIN_PERMISSIONS = ["admin", "maintain", "write"];
  const auth = { login: "", role: "" };
  const isAdmin = () => auth.role === "admin";
  const canEdit = () => isAdmin();

  function github(path, token) {
    return fetch("https://api.github.com" + path, {
      headers: { Accept: "application/vnd.github+json", Authorization: "Bearer " + token },
    }).then((r) => (r.ok ? r.json() : Promise.reject(r.status)), () => Promise.reject("offline"));
  }
  // Who the token belongs to, and whether they're an admin of REPO.
  function checkToken(token) {
    return github("/user", token).then((u) => Promise.all([
      github(`/repos/${REPO}/collaborators/${encodeURIComponent(u.login)}/permission`, token).then((p) => p.permission, () => ""),
      github(`/repos/${REPO}`, token).then((r) => r.permissions || {}, () => ({})),
    ]).then(([permission, p]) => ({
      login: u.login,
      role: ADMIN_PERMISSIONS.includes(permission) || p.admin || p.maintain || p.push ? "admin" : "",
    })));
  }
  function savedAuth() { try { return JSON.parse(store.get(AUTH_KEY, "null")); } catch (e) { return null; } }
  function setAuth(a) {
    auth.login = (a && a.login) || "";
    auth.role = (a && a.role) || "";
    // Both may be missing if the browser still has an older index.html cached.
    const badge = document.getElementById("auth-badge");
    if (badge) {
      badge.hidden = !auth.login;
      badge.textContent = auth.login + (isAdmin() ? " · admin" : "");
      badge.title = "Signed in" + (isAdmin() ? " as an admin" : "") + ". Open to sign out.";
    }
    const foot = document.getElementById("auth-foot");
    if (foot) foot.textContent = auth.login ? "Signed in as " + auth.login : "Admin sign-in";
  }
  function signOut() {
    try { localStorage.removeItem(AUTH_KEY); sessionStorage.removeItem("vd-auth-checked"); } catch (e) { /* ignore */ }
    setAuth(null);
  }
  // Check a saved token once per browser session, in case it expired or the role changed.
  function recheckAuth() {
    const a = savedAuth();
    if (!a || !a.token) return;
    try { if (sessionStorage.getItem("vd-auth-checked")) return; } catch (e) { /* check anyway */ }
    checkToken(a.token).then((r) => {
      store.set(AUTH_KEY, JSON.stringify(Object.assign(a, r)));
      try { sessionStorage.setItem("vd-auth-checked", "1"); } catch (e) { /* ignore */ }
      if (r.login !== auth.login || r.role !== auth.role) { setAuth(r); render(); }
    }, (status) => { if (status === 401) { signOut(); render(); } });
  }

  // Google needs a session token before any tile request. Tokens last about
  // two weeks, so they are kept in the browser and reused until they expire.
  function googleSession(name, body) {
    const cacheKey = "vd-google-" + name;
    try {
      const c = JSON.parse(store.get(cacheKey, "null"));
      if (c && c.key === GOOGLE_MAPS_API_KEY && c.expiry * 1000 > Date.now() + 3600e3) return Promise.resolve(c.session);
    } catch (e) { /* ignore */ }
    return fetch("https://tile.googleapis.com/v1/createSession?key=" + encodeURIComponent(GOOGLE_MAPS_API_KEY), {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    }).then((r) => { if (!r.ok) throw new Error("createSession " + r.status); return r.json(); })
      .then((j) => {
        store.set(cacheKey, JSON.stringify({ key: GOOGLE_MAPS_API_KEY, session: j.session, expiry: +j.expiry }));
        return j.session;
      });
  }
  function initImagery() {
    if (requested !== "google") return Promise.resolve();
    if (!GOOGLE_MAPS_API_KEY) {
      fallbackReason = "no Google Maps API key is set in config.js";
      console.warn("Google imagery requested but " + fallbackReason + "; using Esri instead.");
      return Promise.resolve();
    }
    const base = { language: "en-US", region: "US" };
    return googleSession("satellite", Object.assign({ mapType: "satellite" }, base))
      .then((s) => {
        google.session = s;
        return googleSession("labels", Object.assign({ mapType: "satellite", layerTypes: ["layerRoadmap"], overlay: true }, base))
          .then((l) => { google.labels = l; }).catch(() => { /* labels are optional */ });
      })
      .catch((err) => {
        fallbackReason = "Google imagery could not be loaded";
        console.warn("Google imagery unavailable, using Esri instead:", err);
        google.session = "";
      });
  }
  const googleUrl = (session) => GOOGLE_TILES + "?session=" + encodeURIComponent(session) + "&key=" + encodeURIComponent(GOOGLE_MAPS_API_KEY);

  // Google's terms require the attribution it returns for the area in view, and
  // its logo. The same reply says how far in the imagery goes for that area.
  function googleCredit(m, layer) {
    let current = "", timer = null;
    const logo = L.control({ position: "bottomleft" });
    logo.onAdd = () => { const d = L.DomUtil.create("div", "google-logo"); d.textContent = "Google Maps"; return d; };
    logo.addTo(m);
    const refresh = () => {
      const b = m.getBounds();
      const q = "session=" + encodeURIComponent(google.session) + "&key=" + encodeURIComponent(GOOGLE_MAPS_API_KEY) +
        "&zoom=" + Math.round(m.getZoom()) + "&north=" + Math.min(b.getNorth(), 89.9) + "&south=" + Math.max(b.getSouth(), -89.9) +
        "&east=" + L.Util.wrapNum(b.getEast(), [-180, 180], true) + "&west=" + L.Util.wrapNum(b.getWest(), [-180, 180], true);
      fetch("https://tile.googleapis.com/tile/v1/viewport?" + q).then((r) => (r.ok ? r.json() : null)).then((j) => {
        if (!j || !m.attributionControl) return;
        if (j.copyright && j.copyright !== current) {
          if (current) m.attributionControl.removeAttribution(esc(current));
          current = j.copyright;
          m.attributionControl.addAttribution(esc(current));
        }
        const deepest = Math.max.apply(null, (j.maxZoomRects || []).map((r) => r.maxZoom).concat([0]));
        if (deepest && deepest !== layer.options.maxNativeZoom) { layer.options.maxNativeZoom = deepest; layer.redraw(); }
      }).catch(() => { /* keep the last credit */ });
    };
    m.on("moveend", () => { clearTimeout(timer); timer = setTimeout(refresh, 500); });
    m.whenReady(refresh);
  }

  function imageryLayer(short, m) {
    if (google.session) {
      const layer = L.tileLayer(googleUrl(google.session), { maxZoom: 21, maxNativeZoom: 19 });
      if (m) googleCredit(m, layer);
      return layer;
    }
    return L.tileLayer(IMAGERY.url, { maxZoom: 19, maxNativeZoom: 19, attribution: short ? IMAGERY.short : IMAGERY.attribution });
  }
  function labelsLayer() {
    if (google.session && google.labels) return L.tileLayer(googleUrl(google.labels), { maxZoom: 21, maxNativeZoom: 19, pane: "overlayPane" });
    return L.tileLayer(LABELS_URL, { maxZoom: 19, pane: "overlayPane" });
  }
  // Satellite + an optional "Place labels" overlay that remembers its setting.
  function addImagery(m) {
    imageryLayer(false, m).addTo(m);
    const labels = labelsLayer();
    if (state.labels) labels.addTo(m);
    L.control.layers(null, { "Place labels": labels }, { position: "topright" }).addTo(m);
    m.on("overlayadd", () => { state.labels = true; store.set("vd-labels", "1"); });
    m.on("overlayremove", () => { state.labels = false; store.set("vd-labels", "0"); });
  }

  // linked=false when the chip sits inside another link (nested <a> is invalid HTML).
  function catChip(catId, linked = true) {
    const c = state.catById[catId];
    if (!c) return "";
    const inner = `<span class="dot" style="background:${esc(c.color)}"></span>${esc(c.name)}`;
    return linked
      ? `<a class="chip" href="#/categories#cat-${esc(c.id)}">${inner}</a>`
      : `<span class="chip">${inner}</span>`;
  }

  function trackerLinks(type) {
    return type.gem_trackers.map((id) => {
      const t = state.trackerById[id];
      return t ? `<a class="tracker" href="${esc(t.url)}" target="_blank" rel="noopener">${esc(t.name)} ↗</a>` : "";
    }).join("");
  }

  function typeText(t) {
    const c = state.catById[t.category] || {};
    const trackers = t.gem_trackers.map((id) => (state.trackerById[id] || {}).name).join(" ");
    return norm([t.name, t.id, c.name, t.also_called.join(" "), t.description, t.visual_cues.join(" "), trackers].join(" "));
  }
  function exampleText(ex) {
    const t = state.typeById[ex.type] || {};
    const c = state.catById[t.category] || {};
    return norm([
      ex.title, ex.facility_name, ex.country, ex.region, ex.description,
      ex.tags.join(" "), ex.gem_id, ex.source_id, ex.confidence, t.name, (t.also_called || []).join(" "), c.name,
    ].join(" "));
  }
  function matches(text, query) {
    return norm(query).split(/\s+/).filter(Boolean).every((w) => text.includes(w));
  }

  // A cover is a small, non-interactive live map, created only when it
  // scrolls into view so long lists stay fast.
  function coverHTML(ex, zoomOffset) {
    if (!ex) return `<div class="no-cover">No example yet</div>`;
    return `<div class="cover" data-lat="${ex.lat}" data-lon="${ex.lon}" data-zoom="${ex.zoom + (zoomOffset || 0)}" aria-label="Satellite view of ${esc(ex.title)}"></div>`;
  }

  function mountCovers() {
    if (observer) observer.disconnect();
    observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        const el = entry.target;
        observer.unobserve(el);
        const m = L.map(el, {
          zoomControl: false, attributionControl: true, dragging: false, scrollWheelZoom: false,
          doubleClickZoom: false, boxZoom: false, keyboard: false, touchZoom: false, tap: false,
        }).setView([+el.dataset.lat, +el.dataset.lon], +el.dataset.zoom);
        m.attributionControl.setPrefix(false);
        imageryLayer(true, m).addTo(m);
        maps.push(m);
      });
    }, { rootMargin: "200px" });
    main.querySelectorAll(".cover").forEach((el) => observer.observe(el));
  }

  function cardHTML(ex) {
    const t = state.typeById[ex.type];
    const c = state.catById[t.category];
    const place = [ex.region, ex.country].filter(Boolean).join(", ");
    return `<a class="card" href="#/example/${esc(ex.id)}">
      <div class="thumb">${coverHTML(ex, -1)}</div>
      <div class="card-body">
        <div class="card-type"><span class="dot" style="background:${esc(c.color)}"></span>${esc(t.name)}</div>
        <div class="card-title">${esc(ex.title)}</div>
        <div class="card-meta">${esc(place)}${ex.confidence === "uncertain" ? ` <span class="conf-badge uncertain">uncertain</span>` : ""}</div>
      </div>
    </a>`;
  }

  function cuesHTML(t, title) {
    const c = state.catById[t.category];
    return `<div class="cues" style="border-left-color:${esc(c.color)}">
      <h3>${esc(title || "How to recognise it")}</h3>
      <ul>${t.visual_cues.map((q) => `<li>${esc(q.replace(/\.$/, ""))}</li>`).join("")}</ul>
    </div>`;
  }

  // A full interactive map.
  function bigMap(el, ex, color) {
    const m = L.map(el, { scrollWheelZoom: false }).setView([ex.lat, ex.lon], ex.zoom);
    addImagery(m);
    L.control.scale({ imperial: false }).addTo(m);
    L.circleMarker([ex.lat, ex.lon], { radius: 6, color: "#fff", weight: 2, fillColor: color, fillOpacity: 1 })
      .addTo(m).bindTooltip(esc(ex.title));
    // Let people scroll the page past the map; zoom with the buttons, or click first.
    m.once("click", () => m.scrollWheelZoom.enable());
    const reset = L.control({ position: "topleft" });
    reset.onAdd = () => {
      const a = L.DomUtil.create("a", "leaflet-bar reset-view");
      a.href = "#"; a.title = "Back to the example view"; a.innerHTML = "⌖";
      L.DomEvent.on(a, "click", (e) => { L.DomEvent.preventDefault(e); m.setView([ex.lat, ex.lon], ex.zoom); });
      return a;
    };
    reset.addTo(m);
    maps.push(m);
    return m;
  }

  function externalLinks(ex) {
    const { lat, lon } = ex;
    return `<a href="https://www.google.com/maps/@${lat},${lon},${Math.max(300, 40000000 / Math.pow(2, ex.zoom)).toFixed(0)}m/data=!3m1!1e3" target="_blank" rel="noopener">Google Maps satellite ↗</a>
      <a href="https://earth.google.com/web/@${lat},${lon},0a,${Math.round(60000000 / Math.pow(2, ex.zoom))}d,35y,0h,0t,0r" target="_blank" rel="noopener">Google Earth ↗</a>
      <a href="https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=${ex.zoom}/${lat}/${lon}" target="_blank" rel="noopener">OpenStreetMap ↗</a>
      ${ex.reference_url ? `<a href="${esc(ex.reference_url)}" target="_blank" rel="noopener">${/gem\.wiki/.test(ex.reference_url) ? "GEM.wiki page" : "Reference"} ↗</a>` : ""}`;
  }

  // ---------- views ----------
  function viewBrowse() {
    const d = state.data;
    const countries = [...new Set(d.examples.map((e) => e.country).filter(Boolean))].sort();
    const catCount = {};
    d.examples.forEach((e) => {
      const cat = state.typeById[e.type].category;
      catCount[cat] = (catCount[cat] || 0) + 1;
    });

    let list = d.examples.filter((ex) => {
      const t = state.typeById[ex.type];
      if (state.cats.size && !state.cats.has(t.category)) return false;
      if (state.country && ex.country !== state.country) return false;
      if (state.tracker && !t.gem_trackers.includes(state.tracker)) return false;
      if (state.query && !matches(exampleText(ex), state.query)) return false;
      return true;
    });
    if (state.sort === "title") list = list.slice().sort((a, b) => a.title.localeCompare(b.title));
    else if (state.sort === "country") list = list.slice().sort((a, b) => a.country.localeCompare(b.country) || a.title.localeCompare(b.title));

    const active = state.cats.size || state.country || state.tracker;
    main.innerHTML = `
      <h1>Infrastructure from above</h1>
      <p class="lede">A visual dictionary to help researchers recognise energy infrastructure and other features in satellite imagery. Each example is a live satellite view of a real site.</p>
      <div class="browse">
        <details class="filters" ${state.filtersOpen ? "open" : ""}>
          <summary>Filters${active ? " (active)" : ""}</summary>
          <h3>Category</h3>
          ${d.categories.map((c) => `
            <label><input type="checkbox" data-cat="${esc(c.id)}" ${state.cats.has(c.id) ? "checked" : ""}>
              <span class="dot" style="background:${esc(c.color)}"></span>${esc(c.name)}
              <span class="count">${catCount[c.id] || 0}</span></label>`).join("")}
          <h3>Country</h3>
          <select id="f-country"><option value="">All countries</option>
            ${countries.map((c) => `<option ${c === state.country ? "selected" : ""}>${esc(c)}</option>`).join("")}
          </select>
          <h3>GEM tracker</h3>
          <select id="f-tracker"><option value="">Any</option>
            ${d.gem_trackers.map((t) => `<option value="${esc(t.id)}" ${t.id === state.tracker ? "selected" : ""}>${esc(t.name.replace(/^Global /, ""))}</option>`).join("")}
          </select>
          <button id="f-clear" type="button">Clear filters</button>
        </details>
        <section>
          <div class="result-bar">
            <span>${plural(list.length, "example")}${state.query ? ` matching “${esc(state.query)}”` : ""}</span>
            <label>Sort <select id="f-sort">
              <option value="type" ${state.sort === "type" ? "selected" : ""}>Type (A–Z)</option>
              <option value="title" ${state.sort === "title" ? "selected" : ""}>Name (A–Z)</option>
              <option value="country" ${state.sort === "country" ? "selected" : ""}>Country</option>
            </select></label>
          </div>
          ${list.length ? `<div class="grid">${list.map(cardHTML).join("")}</div>`
            : `<p class="empty">No examples match. The <a href="#/index">A–Z index</a> lists every type, including types without examples yet.</p>`}
        </section>
      </div>`;

    main.querySelector("details.filters").addEventListener("toggle", (e) => { state.filtersOpen = e.target.open; });
    main.querySelectorAll("[data-cat]").forEach((el) =>
      el.addEventListener("change", () => {
        el.checked ? state.cats.add(el.dataset.cat) : state.cats.delete(el.dataset.cat);
        render();
      }));
    main.querySelector("#f-country").addEventListener("change", (e) => { state.country = e.target.value; render(); });
    main.querySelector("#f-tracker").addEventListener("change", (e) => { state.tracker = e.target.value; render(); });
    main.querySelector("#f-sort").addEventListener("change", (e) => { state.sort = e.target.value; render(); });
    main.querySelector("#f-clear").addEventListener("click", () => {
      state.cats.clear(); state.country = ""; state.tracker = ""; state.query = ""; search.value = "";
      render();
    });
    mountCovers();
  }

  function viewIndex() {
    const types = state.data.types.filter((t) => !state.query || matches(typeText(t), state.query));
    const groups = {};
    types.forEach((t) => {
      const k = norm(t.name).charAt(0).toUpperCase();
      (groups[k] = groups[k] || []).push(t);
    });
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
    const withEx = state.data.types.filter((t) => t.count > 0).length;

    main.innerHTML = `
      <h1>A–Z index</h1>
      <p class="lede">${plural(state.data.types.length, "infrastructure type")}, ${withEx} with examples so far. Greyed entries still need an example location. <a href="#/add">Add one</a>.</p>
      <nav class="letters" aria-label="Jump to letter">
        ${letters.map((x) => groups[x] ? `<a href="#/index" data-jump="${x}">${x}</a>` : `<span>${x}</span>`).join("")}
      </nav>
      ${types.length ? "" : `<p class="empty">No types match “${esc(state.query)}”.</p>`}
      ${Object.keys(groups).sort().map((x) => `
        <section class="letter-group" id="letter-${x}">
          <h2>${x}</h2>
          ${groups[x].map((t) => {
            const cover = t.cover ? state.exById[t.cover] : null;
            return `<a class="entry ${t.count ? "" : "empty-type"}" href="#/type/${esc(t.id)}">
              <div class="entry-thumb">${cover ? coverHTML(cover, -2) : ""}</div>
              <div>
                <div class="entry-name">${esc(t.name)}</div>
                <div class="entry-sub">${catChip(t.category, false)} ${t.also_called.length ? "· also: " + esc(t.also_called.join(", ")) : ""}</div>
              </div>
              <div class="entry-count">${t.count ? plural(t.count, "example") : "No examples yet"}</div>
            </a>`;
          }).join("")}
        </section>`).join("")}`;

    main.querySelectorAll("[data-jump]").forEach((a) =>
      a.addEventListener("click", (e) => {
        e.preventDefault();
        document.getElementById("letter-" + a.dataset.jump).scrollIntoView();
      }));
    mountCovers();
  }

  function viewCategories() {
    const d = state.data;
    main.innerHTML = `
      <h1>By category</h1>
      <p class="lede">Infrastructure types grouped by sector. Each tile opens the dictionary entry.</p>
      ${d.categories.map((c) => {
        const types = d.types.filter((t) => t.category === c.id && (!state.query || matches(typeText(t), state.query)));
        if (!types.length) return "";
        return `<section class="cat-section" id="cat-${esc(c.id)}">
          <div class="cat-head" style="border-color:${esc(c.color)}">
            <h2>${esc(c.name)}</h2><p>${esc(c.description)}</p>
          </div>
          <div class="type-tiles">
            ${types.map((t) => `<a class="type-tile ${t.count ? "" : "empty-type"}" href="#/type/${esc(t.id)}">
                <div class="thumb">${coverHTML(t.cover ? state.exById[t.cover] : null, -1)}</div>
                <div class="label">${esc(t.name)}<small>${t.count ? plural(t.count, "example") : "Needs an example"}</small></div>
              </a>`).join("")}
          </div>
        </section>`;
      }).join("")}`;
    const anchor = location.hash.split("#")[2];
    if (anchor) {
      const el = document.getElementById(anchor);
      if (el) el.scrollIntoView();
    }
    mountCovers();
  }

  function viewType(id) {
    const t = state.typeById[id];
    if (!t) return notFound();
    const c = state.catById[t.category];
    const examples = state.data.examples.filter((e) => e.type === id);
    const cover = t.cover ? state.exById[t.cover] : null;
    const parent = t.parent ? state.typeById[t.parent] : null;
    const children = (t.children || []).map((k) => state.typeById[k]).filter(Boolean);
    main.innerHTML = `
      <div class="crumbs"><a href="#/index">A–Z index</a> › <a href="#/categories#cat-${esc(c.id)}">${esc(c.name)}</a>${parent ? ` › <a href="#/type/${esc(parent.id)}">${esc(parent.name)}</a>` : ""}</div>
      <h1>${esc(t.name)}</h1>
      <div class="detail">
        <div>
          ${cover
            ? `<div id="bigmap" class="bigmap"></div>
               <p class="map-caption">Example: <a href="#/example/${esc(cover.id)}">${esc(cover.title)}</a>, ${esc(cover.country)}. Drag and zoom to explore.</p>`
            : `<div class="bigmap no-cover"><span>No example location yet. <a href="#/add?type=${esc(t.id)}">Add one</a>.</span></div>`}
        </div>
        <div>
          <p>${catChip(t.category)}</p>
          ${parent ? `<p class="part-of">Found inside: <a href="#/type/${esc(parent.id)}"><strong>${esc(parent.name)}</strong></a></p>` : ""}
          <p>${esc(t.description)}</p>
          ${t.also_called.length ? `<p class="entry-sub">Also called: ${esc(t.also_called.join(", "))}</p>` : ""}
          ${cuesHTML(t)}
          ${t.gem_trackers.length ? `<div class="trackers"><h3>Tracked by Global Energy Monitor</h3>${trackerLinks(t)}</div>` : ""}
          ${canEdit() ? `<div class="links"><a class="edit-link" href="#/edit-type/${encodeURIComponent(t.id)}">✎ Edit this entry</a></div>` : ""}
        </div>
      </div>
      <h2>Examples (${examples.length}) <a class="add-link" href="#/add?type=${esc(t.id)}">+ Add an example</a></h2>
      ${examples.length ? `<div class="grid">${examples.map(cardHTML).join("")}</div>` : `<p class="empty">No examples yet.</p>`}
      ${children.length ? `<h2>Components found inside (${children.length})</h2>
        <p class="lede">Smaller features to look for within this kind of site. Each has its own entry and examples.</p>
        <div class="type-tiles">${children.map((k) => `<a class="type-tile ${k.count ? "" : "empty-type"}" href="#/type/${esc(k.id)}">
            <div class="thumb">${coverHTML(k.cover ? state.exById[k.cover] : null, -1)}</div>
            <div class="label">${esc(k.name)}<small>${k.count ? plural(k.count, "example") : "Needs an example"}</small></div>
          </a>`).join("")}</div>` : ""}
      <section id="history" class="history"><h2>History</h2><p class="hint">Loading…</p></section>`;
    if (cover) bigMap(document.getElementById("bigmap"), cover, c.color);
    mountCovers();
    loadHistory("type", t.id);
  }

  function viewExample(id) {
    const ex = state.exById[id];
    if (!ex) return notFound();
    const t = state.typeById[ex.type];
    const c = state.catById[t.category];
    const others = state.data.examples.filter((e) => e.type === ex.type && e.id !== ex.id);
    const row = (k, v) => (v ? `<dt>${k}</dt><dd>${v}</dd>` : "");
    main.innerHTML = `
      <div class="crumbs"><a href="#/">Browse</a> › <a href="#/type/${esc(t.id)}">${esc(t.name)}</a></div>
      <h1>${esc(ex.title)}</h1>
      <div class="detail">
        <div>
          <div id="bigmap" class="bigmap"></div>
          <p class="map-caption">Live ${providerName()} imagery${fallbackReason ? ` (${esc(fallbackReason)}, so showing Esri)` : ""}. Imagery dates vary by place. Turn on place labels with the layer button.</p>
        </div>
        <div>
          <p><a href="#/type/${esc(t.id)}"><strong>${esc(t.name)}</strong></a> ${catChip(t.category)}</p>
          ${ex.description ? `<p>${esc(ex.description)}</p>` : ""}
          <dl class="meta">
            ${row("Facility", esc(ex.facility_name))}
            ${row("Location", esc([ex.region, ex.country].filter(Boolean).join(", ")))}
            ${row("Coordinates", `<button class="copy" data-copy="${ex.lat}, ${ex.lon}" title="Copy">${ex.lat.toFixed(5)}, ${ex.lon.toFixed(5)}</button>`)}
            ${row("Coordinates precision", esc(ex.coordinates_precision))}
            ${row("GEM ID", esc(ex.gem_id))}
            ${row("Source feature ID", esc(ex.source_id))}
            ${row("Source date", esc(ex.source_date))}
            ${row("Imagery date", esc(ex.imagery_date))}
            ${row("Confidence", ex.confidence ? `<span class="conf-badge ${esc(ex.confidence)}">${esc(ex.confidence)}</span>` : "")}
            ${row("Tags", esc(ex.tags.join(", ")))}
            ${row("Contributor", esc(ex.contributor))}
          </dl>
          <div class="links">${canEdit() ? `<a class="edit-link" href="#/add?edit=${encodeURIComponent(ex.id)}">✎ Edit this example</a>` : ""}${externalLinks(ex)}</div>
          ${t.gem_trackers.length ? `<div class="trackers"><h3>Tracked by Global Energy Monitor</h3>${trackerLinks(t)}</div>` : ""}
        </div>
      </div>
      <div style="margin-top:24px">${cuesHTML(t, "How to recognise " + withArticle(t.name))}</div>
      ${others.length ? `<h2>More ${esc(typeLabel(t.name))} examples</h2><div class="grid">${others.map(cardHTML).join("")}</div>` : ""}
      <section id="history" class="history"><h2>History</h2><p class="hint">Loading…</p></section>`;
    bigMap(document.getElementById("bigmap"), ex, c.color);
    wireCopy();
    mountCovers();
    loadHistory("example", ex.id);
  }

  // ---------- history of examples and dictionary entries ----------
  // site/data/history/<id>.json and history/types/<type id>.json, built by scripts/build.py from the
  // git history of data/catalog.csv and data/taxonomy.csv: every saved version, oldest first, with the whole row.
  const HISTORY = {
    example: { folder: "data/history/", noun: "example", columns: CSV_COLUMNS,
      restore: (id, sha) => `#/add?edit=${encodeURIComponent(id)}&rev=${sha}` },
    type: { folder: "data/history/types/", noun: "entry", columns: TYPE_COLUMNS,
      restore: (id, sha) => `#/edit-type/${encodeURIComponent(id)}?rev=${sha}` },
  };
  function fetchHistory(kind, id) {
    return fetch(HISTORY[kind].folder + encodeURIComponent(id) + ".json", { cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : null)).catch(() => null);
  }

  function loadHistory(kind, id) {
    const el = main.querySelector("#history");
    fetchHistory(kind, id).then((h) => {
      if (!el.isConnected) return;   // the visitor has moved on
      if (!h || !h.versions.length) {
        el.innerHTML = `<h2>History</h2><p class="hint">No saved versions found for this ${HISTORY[kind].noun}.</p>`;
        return;
      }
      el.innerHTML = historyHTML(kind, id, h.versions);
    });
  }

  function historyHTML(kind, id, versions) {
    const k = HISTORY[kind];
    const value = (v) => {
      const s = String(v ?? "");
      return s === "" ? `<span class="muted">blank</span>` : esc(s.length > 400 ? s.slice(0, 400) + "…" : s);
    };
    const field = (c) => esc(c.replace(/_/g, " "));
    const items = versions.slice().reverse().map((v, i) => {
      const current = i === 0;
      const who = v.requested_by || v.author;
      const by = v.approved_by && v.approved_by !== who ? `${esc(who)}, approved by ${esc(v.approved_by)}` : esc(who);
      const issue = v.issue ? ` · <a href="${esc(v.issue)}" target="_blank" rel="noopener">issue #${esc(v.issue.split("/").pop())}</a>` : "";
      const changes = v.kind === "created" ? "" : `
        <table class="rev-changes"><thead><tr><th>Field</th><th>Before</th><th>After</th></tr></thead><tbody>
          ${v.changes.map(([c, a, b]) => `<tr><td>${field(c)}</td><td>${value(a)}</td><td>${value(b)}</td></tr>`).join("")}
        </tbody></table>`;
      const fields = k.columns.filter((c) => (v.row[c] || "") !== "")
        .map((c) => `<dt>${field(c)}</dt><dd>${value(v.row[c])}</dd>`).join("");
      return `<li class="rev${current ? " current" : ""}">
        <div class="rev-head"><strong>${v.kind === "created" ? "Added" : "Edited"}</strong> ${esc(v.date.slice(0, 10))} by ${by}${current ? ` <span class="rev-badge">current version</span>` : ""}</div>
        <div class="rev-meta">${esc(v.summary)} · <a href="https://github.com/${esc(REPO)}/commit/${esc(v.sha)}" target="_blank" rel="noopener"><code>${esc(v.sha.slice(0, 7))}</code></a>${issue}</div>
        ${v.reason ? `<p class="rev-reason">Why: ${esc(v.reason)}</p>` : ""}
        ${changes}
        <div class="rev-actions">
          <details><summary>All fields in this version</summary><dl class="meta">${fields}</dl></details>
          ${!current && canEdit() ? `<a class="button" href="${k.restore(id, esc(v.sha.slice(0, 12)))}">Restore this version</a>` : ""}
        </div>
      </li>`;
    }).join("");
    return `<h2>History</h2>
      <p class="hint">Every saved version of this ${k.noun}, newest first.${canEdit()
        ? " To undo a change, restore the version before it: the edit form opens with that version's values, and saving it adds a new version, so nothing is lost."
        : ""}</p>
      <ol class="rev-list">${items}</ol>`;
  }

  function wireCopy() {
    main.querySelectorAll("[data-copy]").forEach((b) =>
      b.addEventListener("click", () => {
        if (!navigator.clipboard) return;
        navigator.clipboard.writeText(b.dataset.copy).then(() => {
          b.classList.add("copied");
          setTimeout(() => b.classList.remove("copied"), 1200);
        });
      }));
  }

  // Continent of each country in the examples. A country missing here is listed under "Other".
  const CONTINENTS = {
    Africa: ["Algeria", "Kenya", "Libya", "Nigeria", "South Africa"],
    Asia: ["Azerbaijan", "Bangladesh", "Cambodia", "China", "India", "Indonesia", "Iran", "Iraq", "Israel", "Japan",
      "Kazakhstan", "Kuwait", "Russia", "Saudi Arabia", "South Korea", "Taiwan", "Thailand", "Turkmenistan", "Türkiye",
      "United Arab Emirates"],
    Europe: ["Germany", "Iceland", "Italy", "Netherlands", "Poland", "Romania", "Spain", "Sweden", "Ukraine", "United Kingdom"],
    "North America": ["Canada", "Mexico", "Puerto Rico", "United States"],
    "South America": ["Brazil", "Venezuela"],
    Oceania: ["Australia"],
  };
  const continentOf = {};
  Object.keys(CONTINENTS).forEach((k) => CONTINENTS[k].forEach((c) => (continentOf[c] = k)));
  const continent = (country) => continentOf[country] || "Other";

  // The map shares the category and country filters with Browse, and adds type and continent filters.
  function viewMap() {
    const d = state.data;
    const base = d.examples.filter((ex) => !state.query || matches(exampleText(ex), state.query));
    const catOf = (ex) => state.typeById[ex.type].category;
    const catCount = {};
    base.forEach((ex) => { catCount[catOf(ex)] = (catCount[catOf(ex)] || 0) + 1; });
    const cats = d.categories.filter((c) => catCount[c.id]);

    main.innerHTML = `
      <h1>Map of examples</h1>
      <p class="lede">Pick one or more categories to show only those. Click a point to open its example.</p>
      <div class="map-filters">
        <div class="cat-toggles" role="group" aria-label="Show categories">
          <button type="button" class="cat-toggle" data-all>All categories</button>
          ${cats.map((c) => `<button type="button" class="cat-toggle" data-cat="${esc(c.id)}">
            <span class="dot" style="background:${esc(c.color)}"></span>${esc(c.name)}<span class="count">${catCount[c.id]}</span></button>`).join("")}
        </div>
        <div class="map-selects">
          <label>Type <select id="m-type"></select></label>
          <label>Continent <select id="m-continent"></select></label>
          <label>Country <select id="m-country"></select></label>
          <span id="m-count" class="map-count" aria-live="polite"></span>
        </div>
      </div>
      <div id="worldmap" class="worldmap"></div>`;

    const m = L.map("worldmap", { worldCopyJump: true }).setView([25, 10], 2);
    addImagery(m);
    const layer = L.featureGroup().addTo(m);
    const typeSel = main.querySelector("#m-type");
    const countrySel = main.querySelector("#m-country");
    const continentSel = main.querySelector("#m-continent");
    const inCats = (ex) => !state.cats.size || state.cats.has(catOf(ex));
    // Each option shows how many examples it holds, e.g. "Poland (10)".
    const options = (values, current, allLabel, labelOf, countOf) =>
      `<option value="">${allLabel}</option>` +
      values.map((v) => `<option value="${esc(v)}" ${v === current ? "selected" : ""}>${esc(labelOf(v))} (${countOf(v)})</option>`).join("");
    const tally = (list, key) => { const n = {}; list.forEach((ex) => { const k = key(ex); n[k] = (n[k] || 0) + 1; }); return n; };

    function update(fit) {
      // Each list offers only what the filters before it leave: categories → type → continent → country.
      const inCatList = base.filter(inCats);
      const typeN = tally(inCatList, (ex) => ex.type);
      const typeIds = Object.keys(typeN).sort((a, b) => state.typeById[a].name.localeCompare(state.typeById[b].name));
      if (!typeIds.includes(state.mapType)) state.mapType = "";
      typeSel.innerHTML = options(typeIds, state.mapType, "All types", (id) => state.typeById[id].name, (id) => typeN[id]);

      const byType = inCatList.filter((ex) => !state.mapType || ex.type === state.mapType);
      const contN = tally(byType, (ex) => continent(ex.country));
      const conts = Object.keys(contN).sort((a, b) => (a === "Other") - (b === "Other") || a.localeCompare(b));
      // Picking a country on Browse should still work here: adopt its continent.
      if (state.country && !state.mapContinent) state.mapContinent = continent(state.country);
      if (!conts.includes(state.mapContinent)) state.mapContinent = "";
      continentSel.innerHTML = options(conts, state.mapContinent, "All continents", (c) => c, (c) => contN[c]);

      const byCont = byType.filter((ex) => !state.mapContinent || continent(ex.country) === state.mapContinent);
      const countryN = tally(byCont.filter((ex) => ex.country), (ex) => ex.country);
      const countries = Object.keys(countryN).sort();
      if (!countries.includes(state.country)) state.country = "";
      countrySel.innerHTML = options(countries, state.country, "All countries", (c) => c, (c) => countryN[c]);
      const shown = byCont.filter((ex) => !state.country || ex.country === state.country);

      main.querySelectorAll("[data-cat]").forEach((b) => b.setAttribute("aria-pressed", state.cats.has(b.dataset.cat)));
      main.querySelector("[data-all]").setAttribute("aria-pressed", !state.cats.size);
      main.querySelector(".cat-toggles").classList.toggle("filtered", state.cats.size > 0);
      main.querySelector("#m-count").textContent = shown.length === base.length
        ? plural(base.length, "example") : `${shown.length} of ${plural(base.length, "example")} shown`;

      layer.clearLayers();
      shown.forEach((ex) => {
        const t = state.typeById[ex.type];
        const c = state.catById[t.category];
        L.circleMarker([ex.lat, ex.lon], { radius: 6, color: "#fff", weight: 1.5, fillColor: c.color, fillOpacity: 0.95 })
          .bindTooltip(`<strong>${esc(ex.title)}</strong><br>${esc(t.name)}`)
          .on("click", () => { location.hash = "#/example/" + ex.id; })
          .addTo(layer);
      });
      if (fit && shown.length) m.fitBounds(layer.getBounds().pad(0.1), { maxZoom: shown.length === 1 ? 14 : 8 });
    }

    main.querySelectorAll("[data-cat]").forEach((b) => b.addEventListener("click", () => {
      const id = b.dataset.cat;
      state.cats.has(id) ? state.cats.delete(id) : state.cats.add(id);
      update(true);
    }));
    main.querySelector("[data-all]").addEventListener("click", () => { state.cats.clear(); update(true); });
    typeSel.addEventListener("change", () => { state.mapType = typeSel.value; update(true); });
    continentSel.addEventListener("change", () => { state.mapContinent = continentSel.value; state.country = ""; update(true); });
    countrySel.addEventListener("change", () => { state.country = countrySel.value; update(true); });

    update(true);
    maps.push(m);
  }

  // ---------- add an example ----------
  // Parses "lat, lon", "lat lon", or a Google Maps / Google Earth / OSM URL.
  function parseLocation(text) {
    const s = String(text || "").trim();
    let m = s.match(/@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)(?:,(\d+(?:\.\d+)?)z)?/); // Google Maps @lat,lon,zoomz
    if (m) return { lat: +m[1], lon: +m[2], zoom: m[3] ? Math.round(+m[3]) : null };
    m = s.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/); // Google place URL
    if (m) return { lat: +m[1], lon: +m[2], zoom: null };
    m = s.match(/map=(\d+)\/(-?\d+(?:\.\d+)?)\/(-?\d+(?:\.\d+)?)/); // OpenStreetMap
    if (m) return { lat: +m[2], lon: +m[3], zoom: +m[1] };
    m = s.match(/^\s*\(?\s*(-?\d+(?:\.\d+)?)\s*[,;\s]\s*(-?\d+(?:\.\d+)?)\s*\)?\s*$/); // "lat, lon"
    if (m) return { lat: +m[1], lon: +m[2], zoom: null };
    return null;
  }

  function csvCell(v) {
    const s = String(v == null ? "" : v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function nextId(typeId) {
    let max = 0;
    const re = new RegExp("^" + typeId + "-(\\d+)$");
    state.data.examples.forEach((e) => { const m = e.id.match(re); if (m) max = Math.max(max, +m[1]); });
    JSON.parse(store.get("vd-draft-list", "[]")).forEach((r) => { const m = String(r.id).match(re); if (m) max = Math.max(max, +m[1]); });
    return typeId + "-" + String(max + 1).padStart(4, "0");
  }

  function viewAdd() {
    const d = state.data;
    const params = new URLSearchParams(location.hash.split("?")[1] || "");
    // Edit mode (#/add?edit=<id>): the same form, filled in from an existing
    // example, submitted as an edit that replaces its row when approved.
    const editId = params.get("edit") || "";
    const orig = editId ? state.exById[editId] : null;
    if (editId && !orig) return notFound();
    if (orig && !canEdit()) {
      main.innerHTML = `<div class="crumbs"><a href="#/example/${encodeURIComponent(orig.id)}">← Back to the example</a></div>
        <h1>Edit an example</h1>
        <p class="lede">Editing examples is limited to admins for now. If you're one, <a href="#/admin">sign in</a> first.</p>`;
      return;
    }
    // Restoring an earlier version (#/add?edit=<id>&rev=<commit>): the form is filled from that version.
    const revId = orig ? (params.get("rev") || "").replace(/[^0-9a-f]/gi, "") : "";
    const preType = orig ? orig.type : params.get("type") || "";
    // From the Area search page: #/add?type=…&at=lat,lon&z=18&found=<search>/<candidate>&title=…
    const found = orig ? "" : (params.get("found") || "").replace(/[^a-z0-9/-]/gi, "");
    const list = () => JSON.parse(store.get("vd-draft-list", "[]"));
    const typeOptions = d.categories.map((c) => `<optgroup label="${esc(c.name)}">${
      d.types.filter((t) => t.category === c.id).sort((a, b) => a.name.localeCompare(b.name))
        .map((t) => `<option value="${esc(t.id)}" ${t.id === preType ? "selected" : ""}>${esc(t.name)}</option>`).join("")
    }</optgroup>`).join("");

    main.innerHTML = `
      ${orig ? `
      <div class="crumbs"><a href="#/example/${encodeURIComponent(orig.id)}">← Back to the example</a></div>
      <h1>Edit an example</h1>
      <p class="lede">Change the details or reframe the map, then submit. GitHub opens with the fields you changed; press <em>Create</em> there and the change is applied automatically, and shows here in a few minutes. Every version is kept in the example's history, so a change can be undone. ID <code>${esc(orig.id)}</code> stays the same.</p>` : `
      <h1>Add an example</h1>
      <p class="lede">Frame the site in the crosshair, choose its type, fill in the details, then submit it. A maintainer reviews each submission before it appears.</p>
      ${found ? `<p class="found-note">From area search <a href="#/area?s=${esc(found.split("/")[0])}">${esc(found)}</a>. Check the frame on this imagery, adjust the title, then submit it, or press <em>Add to my list</em> to send several finds together.</p>` : ""}`}
      <div class="add-layout">
        <div>
          <form id="goto" class="goto">
            <input id="loc" type="text" placeholder="Paste coordinates (29.743, -93.870), a Google Maps link, or a place name" autocomplete="off">
            <button type="submit">Go</button>
          </form>
          <p id="goto-msg" class="hint"></p>
          <div class="add-map-wrap">
            <div id="addmap" class="bigmap"></div>
            <div class="crosshair" aria-hidden="true"></div>
          </div>
          <p class="map-caption"><strong>The saved view is exactly what's inside the map:</strong> centre and zoom. Pan and zoom until the feature fills the frame. Click to recentre.</p>
          <p class="readout">Centre <span id="ro-latlon"></span> · zoom <span id="ro-zoom"></span></p>
        </div>
        <form id="addform" class="add-form" autocomplete="off">
          <label>Infrastructure type *
            <select name="infra_type" required><option value="">Choose a type…</option>${typeOptions}</select></label>
          <div id="type-hint" class="hint"></div>
          <label>Title *<input name="title" required placeholder="e.g. Sabine Pass LNG"></label>
          <div class="two">
            <label>Country *<input name="country" required></label>
            <label>Region / state<input name="region"></label>
          </div>
          <label>Facility name<input name="facility_name" placeholder="Official name, if any"></label>
          <div class="two">
            <label>GEM ID<input name="gem_id" placeholder="e.g. G100000109409"></label>
            <label>Reference URL<input name="reference_url" type="url" placeholder="https://www.gem.wiki/…"></label>
          </div>
          <div class="two">
            <label>Imagery date<input name="imagery_date" placeholder="2023-08" pattern="\\d{4}(-\\d{2}(-\\d{2})?)?"></label>
            <label>Confidence<select name="confidence"><option value="">Not recorded</option><option value="high">High</option><option value="uncertain">Uncertain</option></select></label>
          </div>
          <label>What to notice<textarea name="description" rows="3" placeholder="What does this example show? Which features are visible?"></textarea></label>
          <div class="two">
            <label>Tags<input name="tags" placeholder="coastal; under construction"></label>
            <label>Your name or handle<input name="contributor"></label>
          </div>
          ${orig ? `
          <div class="two">
            <label>Source feature ID<input name="source_id"></label>
            <label>Source date<input name="source_date" placeholder="2024-06"></label>
          </div>
          <label>Coordinates precision<select name="coordinates_precision"><option value="">Not recorded</option><option value="estimated">Estimated</option><option value="extracted">Extracted</option><option value="reported">Reported</option></select></label>` : ""}
          <label class="check"><input type="checkbox" name="cover"> Use as the cover image for this type</label>
          ${orig ? `<label>Why the change?<textarea name="reason" rows="2" placeholder="e.g. Moved the frame onto the shaft building; confirmed on current imagery"></textarea></label>` : ""}
          <div class="row-preview"><span>Catalog row</span><code id="csvrow"></code></div>
          <div class="add-actions">
            <button type="button" id="btn-submit" class="primary">${orig ? "Submit edit on GitHub" : "Submit on GitHub"}</button>
            ${orig ? "" : `<button type="button" id="btn-list">Add to my list</button>`}
            <button type="button" id="btn-copy">Copy row</button>
          </div>
          <p id="add-msg" class="hint"></p>
        </form>
      </div>
      <section id="mylist"></section>`;

    const form = main.querySelector("#addform");
    const f = (name) => form.elements[name];
    if (!orig) f("contributor").value = store.get("vd-contributor", "");
    if (found) {
      f("title").value = params.get("title") || "";
      f("tags").value = "found by area search";
      f("description").value = "Found by area search " + found + " on NAIP imagery and confirmed by a reviewer.";
    }
    const start = orig ? { lat: orig.lat, lon: orig.lon, zoom: orig.zoom }
      : parseLocation(params.get("at") || "") || { lat: 25, lon: 10, zoom: 2 };
    const startZoom = start.zoom || Math.min(19, Math.max(2, +params.get("z") || 15));
    const m = L.map("addmap", { scrollWheelZoom: true }).setView([start.lat, start.lon], startZoom);
    addImagery(m);
    L.control.scale({ imperial: false }).addTo(m);
    maps.push(m);
    m.on("click", (e) => m.panTo(e.latlng));

    const touched = new Set();
    // The example's current row, in catalog.csv's shape, to compare edits against.
    const origRow = orig && {
      id: orig.id, title: orig.title, infra_type: orig.type,
      latitude: orig.lat, longitude: orig.lon, zoom: orig.zoom,
      country: orig.country, region: orig.region, facility_name: orig.facility_name, gem_id: orig.gem_id,
      reference_url: orig.reference_url, description: orig.description, cover: orig.cover ? "yes" : "",
      contributor: orig.contributor, tags: orig.tags.join("; "), status: "published",
      source_id: orig.source_id, source_date: orig.source_date, imagery_date: orig.imagery_date,
      coordinates_precision: orig.coordinates_precision, confidence: orig.confidence,
    };
    // The map position that keeps its exact recorded coordinates while the map isn't moved.
    let pinned = orig ? { lat: orig.lat, lon: orig.lon, zoom: orig.zoom } : null;
    function fill(r) {
      Object.keys(origRow).forEach((k) => { const el = form.elements[k]; if (el && el.type !== "checkbox" && k in r) el.value = r[k] ?? ""; });
      f("cover").checked = /^(yes|y|true|1)$/i.test(String(r.cover || ""));
    }
    if (orig) {
      fill(origRow);
      touched.add("country"); touched.add("region"); // keep the recorded country and region
    }
    form.addEventListener("input", (e) => { touched.add(e.target.name); update(); });
    f("infra_type").addEventListener("change", () => {
      const t = state.typeById[f("infra_type").value];
      main.querySelector("#type-hint").innerHTML = t
        ? `<strong>Look for:</strong> ${esc(t.visual_cues.slice(0, 4).join("; "))}… <a href="#/type/${esc(t.id)}" target="_blank">full entry</a>`
        : "";
      update();
    });

    function view() {
      const c = m.getCenter().wrap();
      // An unmoved edit keeps the example's recorded coordinates exactly.
      if (pinned && m.getZoom() === pinned.zoom && Math.abs(c.lat - pinned.lat) < 1e-6 && Math.abs(c.lng - pinned.lon) < 1e-6)
        return pinned;
      return { lat: +c.lat.toFixed(5), lon: +c.lng.toFixed(5), zoom: m.getZoom() };
    }
    const val = (name) => (f(name) ? f(name).value.trim() : "");
    function row() {
      const v = view();
      const type = f("infra_type").value;
      return {
        id: orig ? orig.id : type ? nextId(type) : "",
        title: f("title").value.trim(),
        infra_type: type,
        latitude: v.lat, longitude: v.lon, zoom: v.zoom,
        country: f("country").value.trim(),
        region: f("region").value.trim(),
        facility_name: f("facility_name").value.trim(),
        gem_id: f("gem_id").value.trim(),
        reference_url: f("reference_url").value.trim(),
        description: f("description").value.trim().replace(/\s+/g, " "),
        cover: f("cover").checked ? "yes" : "",
        contributor: f("contributor").value.trim(),
        tags: f("tags").value.trim(),
        status: "published",
        source_id: val("source_id") || (found ? "area-search:" + found : ""), source_date: val("source_date"),
        imagery_date: f("imagery_date").value.trim(),
        coordinates_precision: val("coordinates_precision"),
        confidence: f("confidence").value,
      };
    }
    function toCsv(r) { return CSV_COLUMNS.map((k) => csvCell(r[k])).join(","); }
    function update() {
      const v = view();
      main.querySelector("#ro-latlon").textContent = v.lat.toFixed(5) + ", " + v.lon.toFixed(5);
      main.querySelector("#ro-zoom").textContent = v.zoom;
      main.querySelector("#csvrow").textContent = toCsv(row());
    }
    function problems(r) {
      const p = [];
      if (!r.infra_type) p.push("choose a type");
      if (!r.title) p.push("add a title");
      if (!r.country) p.push("add a country");
      if (r.zoom < 12) p.push("zoom in further (at least zoom 12) so the feature is visible");
      return p;
    }
    function say(msg, ok) {
      const el = main.querySelector("#add-msg");
      el.textContent = msg;
      el.className = "hint " + (ok ? "ok" : "warn");
    }

    // Fill country and region from OpenStreetMap once the view settles,
    // unless the user has typed in those fields.
    let geoTimer = null;
    m.on("moveend", () => {
      update();
      clearTimeout(geoTimer);
      if (m.getZoom() < 8 || (touched.has("country") && touched.has("region"))) return;
      geoTimer = setTimeout(() => {
        const v = view();
        fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=8&accept-language=en&lat=${v.lat}&lon=${v.lon}`)
          .then((r) => r.json())
          .then((j) => {
            const a = (j && j.address) || {};
            if (!touched.has("country") && a.country) f("country").value = a.country;
            if (!touched.has("region")) f("region").value = a.state || a.region || a.province || a.county || "";
            update();
          })
          .catch(() => { /* offline or rate-limited: fields stay editable */ });
      }, 900);
    });
    cleanup.push(() => clearTimeout(geoTimer));

    main.querySelector("#goto").addEventListener("submit", (e) => {
      e.preventDefault();
      const text = main.querySelector("#loc").value;
      const msg = main.querySelector("#goto-msg");
      const p = parseLocation(text);
      if (p) {
        if (Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180) { msg.textContent = "Those coordinates are out of range."; return; }
        m.setView([p.lat, p.lon], p.zoom || Math.max(m.getZoom(), 15));
        msg.textContent = "";
        return;
      }
      if (!text.trim()) return;
      msg.textContent = "Searching…";
      fetch(`https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&q=${encodeURIComponent(text)}`)
        .then((r) => r.json())
        .then((j) => {
          if (!j.length) { msg.textContent = "No place found. Try coordinates instead."; return; }
          m.setView([+j[0].lat, +j[0].lon], 15);
          msg.textContent = "Found: " + j[0].display_name + " (search by OpenStreetMap Nominatim)";
        })
        .catch(() => { msg.textContent = "Search is unavailable. Paste coordinates instead."; });
    });

    if (revId) {
      say("Loading the earlier version…", true);
      fetchHistory("example", orig.id).then((h) => {
        const v = h && h.versions.find((x) => x.sha.startsWith(revId));
        if (!main.contains(form)) return;
        if (!v) return say("Couldn't find that earlier version, so the form shows the current one.");
        fill(v.row);
        pinned = { lat: +v.row.latitude, lon: +v.row.longitude, zoom: +v.row.zoom || orig.zoom };
        m.setView([pinned.lat, pinned.lon], pinned.zoom);
        f("reason").value = `Restore the version of ${v.date.slice(0, 10)} (${v.sha.slice(0, 7)})`;
        update();
        const n = changes(row()).length;
        say(n ? `Filled in with the version of ${v.date.slice(0, 10)}: ${plural(n, "field")} ${n === 1 ? "differs" : "differ"} from the current version. Check them, then submit.`
          : "That version is the same as the current one, so there's nothing to restore.", !!n);
      });
    }

    main.querySelector("#btn-copy").addEventListener("click", () => {
      const r = row();
      const p = problems(r);
      if (p.length) return say("Before copying: " + p.join(", ") + ".");
      navigator.clipboard.writeText(toCsv(r)).then(() => say("Copied. Paste it as a new line at the end of data/catalog.csv.", true));
    });

    if (!orig) main.querySelector("#btn-list").addEventListener("click", () => {
      const r = row();
      const p = problems(r);
      if (p.length) return say("Before adding: " + p.join(", ") + ".");
      const l = list(); l.push(r); store.set("vd-draft-list", JSON.stringify(l));
      store.set("vd-contributor", r.contributor);
      say(`Added “${r.title}” to your list. Frame the next one, or submit the whole list below.`, true);
      ["title", "facility_name", "gem_id", "reference_url", "description", "tags"].forEach((n) => (f(n).value = ""));
      f("cover").checked = false;
      update(); renderList();
    });

    main.querySelector("#btn-submit").addEventListener("click", () => {
      const r = row();
      const p = problems(r);
      if (p.length) return say("Before submitting: " + p.join(", ") + ".");
      if (orig) return openEditIssue(r);
      store.set("vd-contributor", r.contributor);
      openIssue([r]);
    });

    // Fields that differ from the example's current row: [column, before, after].
    function changes(r) {
      return CSV_COLUMNS.filter((k) => String(origRow[k] ?? "") !== String(r[k] ?? ""))
        .map((k) => [k, origRow[k], r[k]]);
    }
    function openEditIssue(r) {
      const diff = changes(r);
      if (!diff.length) return say("Nothing has changed yet. Edit a field or reframe the map first.");
      const cell = (v) => (String(v ?? "") === "" ? "_(blank)_" : String(v).replace(/\|/g, "\\|").replace(/\s+/g, " "));
      const reason = val("reason");
      const body = [
        "Submitted from the visual dictionary's **Edit this example** button.",
        "<!-- edit-example -->",
        "",
        `Example \`${r.id}\`: **${origRow.title}**`,
        "",
        "| Field | Before | After |",
        "|---|---|---|",
        diff.map(([k, a, b]) => `| ${k} | ${cell(a)} | ${cell(b)} |`).join("\n"),
        "",
        reason ? "**Why:** " + reason + "\n" : "",
        "Opened by an admin, so the approval workflow applies it automatically and adds it to the example's history.",
        "",
        "```csv",
        CSV_COLUMNS.join(","),
        toCsv(r),
        "```",
      ].join("\n");
      const title = `Edit example: ${origRow.title}`;
      const url = `https://github.com/${REPO}/issues/new?labels=edit-example&title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
      window.open(url, "_blank", "noopener");
      say(`GitHub opened in a new tab with ${plural(diff.length, "change")}. Press “Create” there: the change is applied automatically and shows here in a few minutes.`, true);
    }

    function openIssue(rows) {
      const title = rows.length === 1 ? `New example: ${rows[0].title}` : `New examples: ${rows.length} locations`;
      const body = [
        "Submitted from the visual dictionary's **Add an example** page.",
        "",
        rows.map((r) => `- **${r.title}**: ${(state.typeById[r.infra_type] || {}).name || r.infra_type}, ${r.country} (${r.latitude}, ${r.longitude}, zoom ${r.zoom})`).join("\n"),
        "",
        "A maintainer reviews these locations, then adds the `approved` label to add them to the catalog automatically.",
        "",
        "```csv",
        CSV_COLUMNS.join(","),
        rows.map(toCsv).join("\n"),
        "```",
      ].join("\n");
      const url = `https://github.com/${REPO}/issues/new?labels=new-example&title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`;
      window.open(url, "_blank", "noopener");
      say("GitHub opened in a new tab. Check the issue and press “Create” to send it.", true);
    }

    function renderList() {
      const l = list();
      const el = main.querySelector("#mylist");
      if (!l.length) { el.innerHTML = ""; return; }
      el.innerHTML = `
        <h2>My list (${l.length})</h2>
        <p class="hint">Saved in this browser only. Submit them together or download them as CSV.</p>
        <table class="list-table"><thead><tr><th>Title</th><th>Type</th><th>Location</th><th></th></tr></thead><tbody>
        ${l.map((r, i) => `<tr><td>${esc(r.title)}</td><td>${esc((state.typeById[r.infra_type] || {}).name || r.infra_type)}</td>
          <td><a href="#/add?type=${esc(r.infra_type)}&at=${r.latitude},${r.longitude}" data-goto="${i}">${r.latitude}, ${r.longitude} (z${r.zoom})</a></td>
          <td><button type="button" data-del="${i}" title="Remove">✕</button></td></tr>`).join("")}
        </tbody></table>
        <div class="add-actions">
          <button type="button" id="list-submit" class="primary">Submit all on GitHub</button>
          <button type="button" id="list-csv">Download CSV</button>
          <button type="button" id="list-clear">Clear list</button>
        </div>`;
      el.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", () => {
        const x = list(); x.splice(+b.dataset.del, 1); store.set("vd-draft-list", JSON.stringify(x)); renderList();
      }));
      el.querySelectorAll("[data-goto]").forEach((a) => a.addEventListener("click", (e) => {
        e.preventDefault();
        const r = list()[+a.dataset.goto];
        m.setView([r.latitude, r.longitude], r.zoom);
      }));
      el.querySelector("#list-submit").addEventListener("click", () => openIssue(list()));
      el.querySelector("#list-csv").addEventListener("click", () => {
        const blob = new Blob([CSV_COLUMNS.join(",") + "\n" + list().map(toCsv).join("\n") + "\n"], { type: "text/csv" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob); a.download = "new-examples.csv"; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      });
      el.querySelector("#list-clear").addEventListener("click", () => {
        if (confirm("Remove all examples from your list?")) { store.set("vd-draft-list", "[]"); renderList(); }
      });
    }
    f("infra_type").dispatchEvent(new Event("change")); // show cues for a preselected type
    if (!orig) renderList();
  }

  // ---------- identifier test ----------
  // Results written by scripts/identify.py: Claude's answers for NAIP images of
  // known examples and control points, in data/identifier/ (runs.json lists them).
  function viewIdentifier() {
    const params = new URLSearchParams(location.hash.split("?")[1] || "");
    const stillHere = () => route().view === "identifier";
    main.innerHTML = `<h1>Identifier test</h1><p class="loading">Loading…</p>`;
    fetch("data/identifier/runs.json", { cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : []))
      .catch(() => [])
      .then((runs) => {
        if (!stillHere()) return;
        if (!runs.length) {
          main.innerHTML = `<h1>Identifier test</h1>${identifierIntro()}
            <p class="empty">No test runs yet. Run <code>python3 scripts/identify.py fetch</code>, then <code>.venv/bin/python scripts/identify.py run</code> (see the README).</p>`;
          return;
        }
        const pick = runs.find((r) => r.run_id === params.get("run")) || runs[0];
        return fetch("data/identifier/" + pick.file, { cache: "no-cache" })
          .then((r) => r.json())
          .then((run) => { if (stillHere()) renderIdentifierRun(runs, run, params.get("show") || "all"); });
      })
      .catch(() => { if (stillHere()) main.innerHTML = `<h1>Identifier test</h1><p class="empty">Couldn't load the test results.</p>`; });
  }

  function identifierIntro(run) {
    const n = run ? run.types.length : "the";
    return `<p class="lede">Can Claude recognise coal mine components from this dictionary alone? For each location Claude sees two NAIP aerial images (US, public domain, about 0.6 m per pixel): a ${run ? run.close_m : 200} m close-up and a ${run ? run.context_m / 1000 : 1} km context view, with the descriptions and visual cues of ${n} component types. It isn't told the example's name. Its answers are compared with GEM's labels, which are themselves marked <em>needs imagery check</em>. Control points lie 400 to 700 m from an example, away from any known feature.</p>`;
  }

  function renderIdentifierRun(runs, run, show) {
    const s = run.summary, f = s.features, c = s.controls;
    const typeName = (id) => id === "none" ? "None" : id === "unclear" ? "Unclear" : (run.type_names[id] || (state.typeById[id] || {}).name || id || "–");
    const pct = (a, b) => (b ? Math.round((100 * a) / b) + "%" : "–");
    const stat = (value, label, sub) => `<div class="id-stat"><strong>${value}</strong><span>${label}</span>${sub ? `<small>${sub}</small>` : ""}</div>`;
    const confClass = (x) => (x === "high" ? "high" : x === "low" ? "uncertain" : "");
    const filters = {
      all: () => true,
      correct: (r) => r.match,
      wrong: (r) => !r.match && r.truth !== "none" && !r.error,
      controls: (r) => r.truth === "none",
      errors: (r) => !!r.error,
    };
    const counts = Object.fromEntries(Object.keys(filters).map((k) => [k, run.results.filter(filters[k]).length]));
    const label = { all: "All", correct: "Correct", wrong: "Missed or wrong", controls: "Controls", errors: "Errors" };
    if (!filters[show]) show = "all";
    const when = (iso) => iso.replace("T", " ").replace(/:\d\dZ$/, " UTC");
    const served = run.served_by.filter((m) => m !== run.model);

    const card = (r) => {
      const verdict = r.error ? `<span class="verdict err">Error</span>`
        : r.match ? `<span class="verdict ok">✓ Correct</span>`
        : r.truth === "none" ? `<span class="verdict miss">✗ False positive</span>`
        : `<span class="verdict miss">✗ ${r.predicted === "none" || r.predicted === "unclear" ? "Not identified" : "Wrong type"}</span>`;
      const gemLabel = r.truth === "none"
        ? `<span class="muted">Control point, no known feature</span>`
        : `<a href="#/example/${encodeURIComponent(r.id)}">${esc(typeName(r.truth))}</a>${r.truth_possible ? ` <span class="conf-badge uncertain">possible</span>` : ""}`;
      return `<article class="id-card">
        <div class="id-imgs">
          <a href="${esc(r.chip_urls.close)}" target="_blank" rel="noopener" title="Open the image Claude saw (from USGS; can be slow)"><img loading="lazy" src="${esc(r.chips.close)}" alt="NAIP close-up, ${run.close_m} m across"></a>
          <a href="${esc(r.chip_urls.context)}" target="_blank" rel="noopener" title="Open the image Claude saw (from USGS; can be slow)"><img loading="lazy" src="${esc(r.chips.context)}" alt="NAIP context view, ${run.context_m} m across"></a>
        </div>
        <div class="id-body">
          <div class="id-head">${verdict}<span class="muted">${esc(r.case)}${r.naip && r.naip.date ? " · NAIP " + esc(r.naip.date) : ""}</span></div>
          <dl class="meta">
            <dt>GEM label</dt><dd>${gemLabel}</dd>
            <dt>Claude</dt><dd>${r.error ? esc(r.error) : `<strong>${esc(typeName(r.predicted))}</strong> <span class="conf-badge ${confClass(r.confidence)}">${esc(r.confidence || "")}</span>`}</dd>
            ${r.alternatives && r.alternatives.length ? `<dt>Or</dt><dd>${r.alternatives.map((a) => esc(typeName(a))).join(", ")}</dd>` : ""}
          </dl>
          ${r.evidence ? `<p class="id-evidence">${esc(r.evidence)}</p>` : ""}
          ${r.cue_feedback ? `<details><summary>Feedback on the dictionary</summary><p>${esc(r.cue_feedback)}</p></details>` : ""}
          ${r.truth !== "none" ? `<p class="id-title muted">${esc(r.title)}</p>` : ""}
        </div>
      </article>`;
    };

    main.innerHTML = `
      <h1>Identifier test</h1>
      ${identifierIntro(run)}
      <div class="id-run">
        <label>Run <select id="id-run">${runs.map((r) => `<option value="${esc(r.run_id)}" ${r.run_id === run.run_id ? "selected" : ""}>${esc(when(r.created))} · ${esc(r.model)} · ${esc(r.effort)} · ${r.correct}/${r.features} correct</option>`).join("")}</select></label>
        <span class="muted">${esc(run.model)}${served.length ? ` (some answers from ${esc(served.join(", "))})` : ""}, effort ${esc(run.effort)} · ${s.locations} locations · about $${run.cost_usd.toFixed(2)}${run.git_commit ? ` · commit ${esc(run.git_commit)}` : ""}</span>
      </div>
      <div class="id-stats">
        ${stat(pct(f.correct, f.n), "right type", `${f.correct} of ${f.n} known features`)}
        ${stat(f.in_alternatives, "right type as 2nd choice", "named under “Or”")}
        ${stat(f.wrong_type, "wrong type", "")}
        ${stat(f.said_none + f.unclear, "not identified", `${f.said_none} none, ${f.unclear} unclear`)}
        ${stat(pct(c.said_none, c.n), "controls said none", `${c.false_positive} false positive${c.false_positive === 1 ? "" : "s"}`)}
      </div>
      <h2>By type</h2>
      <table class="list-table id-types"><thead><tr><th>GEM label</th><th>Examples</th><th>Right type</th><th>Claude's answers</th></tr></thead><tbody>
        ${Object.entries(s.by_type).map(([t, v]) => `<tr><td>${esc(typeName(t))}</td><td>${v.n}</td><td>${v.correct} (${pct(v.correct, v.n)})</td>
          <td>${Object.entries(v.predicted).map(([p, n]) => `${esc(typeName(p))} ${n}`).join(", ")}</td></tr>`).join("")}
      </tbody></table>
      <h2>Locations</h2>
      <div class="cat-toggles id-filters">${Object.keys(filters).filter((k) => k !== "errors" || counts.errors).map((k) =>
        `<button type="button" class="cat-toggle" data-show="${k}" aria-pressed="${k === show}">${label[k]} <span class="count">${counts[k]}</span></button>`).join("")}</div>
      <div class="id-grid">${run.results.filter(filters[show]).map(card).join("") || `<p class="empty">Nothing to show.</p>`}</div>`;

    const go = (runId, sh) => { location.hash = `#/identifier?run=${encodeURIComponent(runId)}${sh && sh !== "all" ? "&show=" + sh : ""}`; };
    main.querySelector("#id-run").addEventListener("change", (e) => go(e.target.value, show));
    main.querySelectorAll("[data-show]").forEach((b) => b.addEventListener("click", () => go(run.run_id, b.dataset.show)));
  }

  // ---------- area search ----------
  // Candidates that scripts/search.py found inside a bounding box, with Claude's
  // answers, for a person to accept or reject (data/search/; searches.json lists
  // them). Decisions stay in this browser until downloaded as a CSV and recorded
  // with `search.py review`, which saves them in data/reviews/ for later checks.
  function viewArea() {
    const params = new URLSearchParams(location.hash.split("?")[1] || "");
    const stillHere = () => route().view === "area";
    main.innerHTML = `<h1>Area search</h1><p class="loading">Loading…</p>`;
    fetch("data/search/searches.json", { cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : []))
      .catch(() => [])
      .then((list) => {
        if (!stillHere()) return;
        if (!list.length) {
          main.innerHTML = `<h1>Area search</h1>${areaIntro()}
            <p class="empty">No searches yet. Run <code>.venv/bin/python scripts/search.py find &lt;name&gt; --bbox=…</code> (see the README).</p>`;
          return;
        }
        const pick = list.find((x) => x.name === params.get("s")) || list[0];
        return fetch("data/search/" + pick.file, { cache: "no-cache" })
          .then((r) => r.json())
          .then((s) => { if (stillHere()) renderArea(list, s); });
      })
      .catch(() => { if (stillHere()) main.innerHTML = `<h1>Area search</h1><p class="empty">Couldn't load the search.</p>`; });
  }

  function areaIntro() {
    return `<p class="lede">Find new examples of a component inside a bounding box. <code>scripts/search.py</code> downloads NAIP aerial imagery for the box (US only, public domain), a simple filter with no AI picks out pad-sized patches of bare ground, and an open vision model running on your own computer ranks each patch by how closely it resembles known examples from this dictionary. Claude can check the patches as well. You decide. Accepted finds go through the Add page and become new examples; rejected ones show the next search what to ignore.</p>`;
  }

  function renderArea(list, s) {
    const target = state.typeById[s.target] || { name: s.target };
    const typeName = (id) => id === "none" ? "Nothing built" : id === "unclear" ? "Unclear" : id === "other" ? "Something else"
      : (state.typeById[id] || {}).name || id;
    const key = "vd-review-" + s.name;
    const local = () => { try { return JSON.parse(store.get(key, "{}")); } catch (e) { return {}; } };
    const decisionOf = (c, l) => (l[c.id] ? l[c.id].decision : (c.review || {}).decision) || "";
    const noteOf = (c, l) => (l[c.id] ? l[c.id].note : (c.review || {}).note) || "";
    const knownAt = {};
    s.known.forEach((k) => { if (k.found) knownAt[k.nearest_candidate] = k; });
    const answered = s.candidates.some((c) => c.answer && c.answer.predicted);
    const ranked = !!s.rank;   // scored by search.py rank, a vision model run locally
    const isHit = (c) => c.answer && c.answer.predicted === s.target;
    // "Likely": Claude's answer when there is one, otherwise the local model's top 20.
    const isLikely = (c) => answered ? isHit(c) : ranked && !!c.local && c.local.rank <= 20;
    const likelyLabel = answered ? "Claude says " + target.name.toLowerCase() : "top 20 by the local model";
    const rank = { high: 0, medium: 1, low: 2 };
    const order = (c) => !answered ? 0 : isHit(c) ? rank[c.answer.confidence] ?? 3
      : c.answer && c.answer.predicted === "unclear" ? 4 : c.answer && c.answer.predicted ? 6 : 5;
    const localRank = (x) => x.c.local ? x.c.local.rank : s.candidates.length + x.i;
    const cands = s.candidates.map((c, i) => ({ c, i }))
      .sort((a, b) => order(a.c) - order(b.c) || localRank(a) - localRank(b)).map((x) => x.c);
    const filters = {
      likely: { label: likelyLabel[0].toUpperCase() + likelyLabel.slice(1), test: isLikely, hide: !answered && !ranked },
      all: { label: "All", test: () => true },
      todo: { label: "Not reviewed", test: (c, l) => !decisionOf(c, l) },
      accepted: { label: "Accepted", test: (c, l) => decisionOf(c, l) === "accepted" },
      rejected: { label: "Rejected", test: (c, l) => decisionOf(c, l) === "rejected" },
      unsure: { label: "Unsure", test: (c, l) => decisionOf(c, l) === "unsure" },
      known: { label: "At a known example", test: (c) => !!knownAt[c.id] },
    };
    let show = answered || ranked ? "likely" : "all";
    let limit = 60;
    const m0 = s.summary;
    const stat = (value, label, sub) => `<div class="id-stat"><strong>${value}</strong><span>${label}</span>${sub ? `<small>${sub}</small>` : ""}</div>`;
    const when = (iso) => iso.slice(0, 10);

    main.innerHTML = `
      <h1>Area search</h1>
      ${areaIntro()}
      <div class="id-run">
        <label>Search <select id="area-pick">${list.map((x) => `<option value="${esc(x.name)}" ${x.name === s.name ? "selected" : ""}>${esc(x.title)} · ${esc(when(x.created))}</option>`).join("")}</select></label>
        <span class="muted">Looking for <a href="#/type/${esc(s.target)}">${esc(target.name)}</a> · ${s.area_km2} km² · NAIP ${esc(s.naip_date)}${ranked ? ` · ranked by ${esc(s.rank.model.split("/").pop())} on ${esc(when(s.rank.ranked))}, against ${plural(s.rank.references.length, "example")} and ${plural(s.rank.negatives.length, "rejection")}` : ""}${s.check ? ` · checked by ${esc(s.check.model)}, about $${s.check.cost_usd.toFixed(2)}` : " · not yet checked by Claude"}</span>
      </div>
      <div class="id-stats">
        ${stat(m0.candidates, "candidates", "bare patches found by the filter")}
        ${answered ? stat(m0.target_hits, "Claude says " + esc(target.name.toLowerCase()), `${m0.target_hits_high} with high confidence`)
          : stat("–", "not checked yet", "run <code>search.py check</code>")}
        ${stat(`${m0.known_found_by_prefilter}/${m0.known_target}`, "known examples caught", `by the filter${answered ? `; ${m0.known_confirmed_by_claude} confirmed by Claude` : ""}`)}
        ${ranked ? stat(m0.known_local_ranks && m0.known_local_ranks.length ? m0.known_local_ranks.join(", ") : "–", "local rank of the known ones", `of ${m0.candidates}; 1 = most like the examples`) : ""}
        <div class="id-stat" id="area-tally"></div>
      </div>
      <div id="areamap" class="worldmap area-map"></div>
      <p class="map-caption">Dashed box: the search area. White rings: examples already in the dictionary. Dots: candidates (<span class="area-key hit"></span> ${esc(likelyLabel)}, <span class="area-key accepted"></span> accepted, <span class="area-key rejected"></span> rejected, <span class="area-key other"></span> other). Click a dot to see its card.</p>
      <div class="cat-toggles id-filters" id="area-filters"></div>
      <div class="area-actions">
        <button type="button" id="area-csv" class="primary">Download my decisions (CSV)</button>
        <button type="button" id="area-clear">Clear my decisions</button>
        <span class="hint">Then record them: <code>.venv/bin/python scripts/search.py review ${esc(s.name)} ~/Downloads/${esc(s.name)}-review.csv</code></span>
      </div>
      <div class="id-grid area-grid" id="area-grid"></div>
      <p id="area-more"></p>`;

    // Map: the box, known examples and candidates, on the site's imagery (for people to look at).
    const m = L.map("areamap", { scrollWheelZoom: false });   // the page scrolls past it to the cards
    addImagery(m);
    L.control.scale({ imperial: false }).addTo(m);
    maps.push(m);
    const [x0, y0, x1, y1] = s.bbox;
    L.rectangle([[y0, x0], [y1, x1]], { color: "#fff", weight: 1.5, dashArray: "6 6", fill: false, interactive: false }).addTo(m);
    m.fitBounds([[y0, x0], [y1, x1]], { padding: [10, 10] });
    s.known.forEach((k) => L.circleMarker([k.lat, k.lon], { radius: 9, color: "#fff", weight: 2, fill: false })
      .bindTooltip(`<strong>${esc(k.title)}</strong><br>${esc(typeName(k.type))} (in the dictionary)`)
      .on("click", () => { location.hash = "#/example/" + k.id; }).addTo(m));
    const dots = L.featureGroup().addTo(m);
    const colour = (c, l) => ({ accepted: "#2e9e5b", rejected: "#d64545", unsure: "#e0a100" })[decisionOf(c, l)] || (isLikely(c) ? "#8b7fe8" : "#9aa0a6");
    // A reference: a dictionary example (linked) or a reviewed candidate ("search/c0012").
    const refLink = (src) => src.includes("/") ? esc(src)
      : `<a href="#/example/${encodeURIComponent(src)}">${esc((state.exById[src] || {}).title || src)}</a>`;

    function drawDots() {
      const l = local();
      dots.clearLayers();
      cands.forEach((c) => {
        L.circleMarker([c.lat, c.lon], { radius: isLikely(c) ? 6 : 4, color: "#000", weight: 0.5, fillColor: colour(c, l), fillOpacity: 0.95 })
          .bindTooltip(`${esc(c.id)} · ${c.area_m2} m²${c.local ? " · local rank " + c.local.rank : ""}${c.answer && c.answer.predicted ? "<br>Claude: " + esc(typeName(c.answer.predicted)) : ""}`)
          .on("click", () => focusCard(c))
          .addTo(dots);
      });
    }

    function focusCard(c) {
      const l = local();
      if (!filters[show].test(c, l)) { show = "all"; }
      const idx = cands.filter((x) => filters[show].test(x, l)).indexOf(c);
      if (idx >= limit) limit = idx + 1;
      drawCards();
      const el = main.querySelector(`[data-card="${c.id}"]`);
      if (el) { el.scrollIntoView({ behavior: "smooth", block: "center" }); el.classList.add("flash"); setTimeout(() => el.classList.remove("flash"), 1600); }
    }

    function card(c, l) {
      const d = decisionOf(c, l);
      const a = c.answer || {};
      const k = knownAt[c.id];
      const conf = a.confidence === "high" ? "high" : a.confidence === "low" ? "uncertain" : "";
      const gmaps = `https://www.google.com/maps/@${c.lat},${c.lon},250m/data=!3m1!1e3`;
      const addUrl = `#/add?type=${encodeURIComponent(s.target)}&at=${c.lat},${c.lon}&z=18&found=${encodeURIComponent(s.name + "/" + c.id)}` +
        `&title=${encodeURIComponent(target.name + " near " + s.title)}`;
      return `<article class="id-card area-card ${d}" data-card="${esc(c.id)}">
        <div class="id-imgs one"><img loading="lazy" src="${esc(c.image)}" alt="NAIP close-up of ${esc(c.id)}, 200 m across"></div>
        <div class="id-body">
          <div class="id-head"><strong>${esc(c.id)}</strong>${d ? `<span class="verdict ${d === "accepted" ? "ok" : d === "rejected" ? "miss" : "err"}">${d === "accepted" ? "✓ Accepted" : d === "rejected" ? "✗ Rejected" : "? Unsure"}</span>` : ""}</div>
          <dl class="meta">
            ${c.local ? `<dt>Local</dt><dd><strong>#${c.local.rank}</strong> of ${s.candidates.length} · most like ${refLink(c.local.like)}${c.local.like_rejected ? `; marked down: looks more like rejected ${refLink(c.local.like_rejected)}` : ""}</dd>` : ""}
            ${answered || a.error ? `<dt>Claude</dt><dd>${a.error ? esc(a.error) : a.predicted ? `<strong>${esc(typeName(a.predicted))}</strong> <span class="conf-badge ${conf}">${esc(a.confidence || "")}</span>` : `<span class="muted">Not checked yet</span>`}</dd>` : ""}
            ${a.alternatives && a.alternatives.length ? `<dt>Or</dt><dd>${a.alternatives.map((x) => esc(typeName(x))).join(", ")}</dd>` : ""}
            <dt>Patch</dt><dd>${c.area_m2.toLocaleString()} m² bare · ${Math.round(100 * c.vegetation_around)}% vegetation around</dd>
            ${k ? `<dt>Known</dt><dd><a href="#/example/${encodeURIComponent(k.id)}">${esc(k.title)}</a> (${k.distance_m} m away)</dd>` : ""}
          </dl>
          ${a.evidence ? `<p class="id-evidence">${esc(a.evidence)}</p>` : ""}
          <p class="area-links"><a href="#" data-zoom="${esc(c.id)}">Show on the map</a> · <a href="${gmaps}" target="_blank" rel="noopener">Google Maps ↗</a></p>
          <input class="area-note" data-note="${esc(c.id)}" value="${esc(noteOf(c, l))}" placeholder="Note, e.g. gas well pad" aria-label="Note on ${esc(c.id)}">
          <div class="area-buttons">
            ${k ? `<button type="button" class="${d === "accepted" ? "on" : ""}" data-decide="accepted" data-id="${esc(c.id)}" title="It's already in the dictionary: record that the search found it">Confirm</button>`
              : `<a class="button ${d === "accepted" ? "on" : ""}" href="${addUrl}" data-decide="accepted" data-id="${esc(c.id)}" title="Record it as accepted and open the Add page, framed on it">Accept → add</a>`}
            <button type="button" class="${d === "rejected" ? "on" : ""}" data-decide="rejected" data-id="${esc(c.id)}">Reject</button>
            <button type="button" class="${d === "unsure" ? "on" : ""}" data-decide="unsure" data-id="${esc(c.id)}">Unsure</button>
            ${d ? `<button type="button" class="link" data-decide="" data-id="${esc(c.id)}">Undo</button>` : ""}
          </div>
        </div>
      </article>`;
    }

    function drawCards() {
      const l = local();
      const counts = {};
      Object.keys(filters).forEach((f) => { counts[f] = cands.filter((c) => filters[f].test(c, l)).length; });
      main.querySelector("#area-filters").innerHTML = Object.keys(filters).filter((f) => !filters[f].hide).map((f) =>
        `<button type="button" class="cat-toggle" data-show="${f}" aria-pressed="${f === show}">${esc(filters[f].label)} <span class="count">${counts[f]}</span></button>`).join("");
      const shown = cands.filter((c) => filters[show].test(c, l));
      main.querySelector("#area-grid").innerHTML = shown.slice(0, limit).map((c) => card(c, l)).join("") || `<p class="empty">Nothing to show.</p>`;
      main.querySelector("#area-more").innerHTML = shown.length > limit
        ? `<button type="button" id="area-more-btn">Show ${Math.min(60, shown.length - limit)} more (${shown.length - limit} left)</button>` : "";
      main.querySelector("#area-tally").innerHTML = `<strong>${counts.accepted} / ${counts.rejected}</strong><span>accepted / rejected</span><small>${counts.unsure} unsure · ${counts.todo} not reviewed</small>`;
    }

    function decide(id, decision) {
      const l = local();
      const c = cands.find((x) => x.id === id);
      const note = (main.querySelector(`[data-note="${id}"]`) || {}).value || "";
      if (decision === "" && !(c.review && c.review.decision)) delete l[id];
      else l[id] = { decision, note: note.trim(), at: new Date().toISOString().slice(0, 10) };
      store.set(key, JSON.stringify(l));
    }

    // These listeners sit on <main>, which outlives this page, so they are removed on leaving it.
    const onClick = (e) => {
      const t = e.target.closest("[data-show],[data-decide],[data-zoom],#area-more-btn");
      if (!t) return;
      if (t.dataset.show) { show = t.dataset.show; limit = 60; drawCards(); return; }
      if (t.id === "area-more-btn") { limit += 60; drawCards(); return; }
      if (t.dataset.zoom) {
        e.preventDefault();
        const c = cands.find((x) => x.id === t.dataset.zoom);
        m.setView([c.lat, c.lon], 17);
        main.querySelector("#areamap").scrollIntoView({ behavior: "smooth", block: "center" });
        return;
      }
      decide(t.dataset.id, t.dataset.decide);
      if (t.tagName !== "A") { e.preventDefault(); drawCards(); drawDots(); }
      // Accept on a new find is a link: it also opens the Add page.
    };
    const onChange = (e) => {
      const id = e.target.dataset && e.target.dataset.note;
      if (!id) return;
      const l = local();
      const c = cands.find((x) => x.id === id);
      const d = decisionOf(c, l);
      if (d) { l[id] = { decision: d, note: e.target.value.trim(), at: new Date().toISOString().slice(0, 10) }; store.set(key, JSON.stringify(l)); }
    };
    main.addEventListener("click", onClick);
    main.addEventListener("change", onChange);
    cleanup.push(() => { main.removeEventListener("click", onClick); main.removeEventListener("change", onChange); });
    main.querySelector("#area-pick").addEventListener("change", (e) => { location.hash = "#/area?s=" + encodeURIComponent(e.target.value); });
    main.querySelector("#area-csv").addEventListener("click", () => {
      const l = local();
      const rows = cands.filter((c) => l[c.id]).map((c) => {
        const a = c.answer || {};
        return [s.name, c.id, c.lat, c.lon, l[c.id].decision, l[c.id].note, a.predicted || "", a.confidence || "", l[c.id].at].map(csvCell).join(",");
      });
      if (!rows.length) { alert("You haven't made any decisions in this browser yet."); return; }
      const head = "search,candidate,lat,lon,decision,note,claude_predicted,claude_confidence,reviewed";
      const blob = new Blob([head + "\n" + rows.join("\n") + "\n"], { type: "text/csv" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob); a.download = s.name + "-review.csv"; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
    main.querySelector("#area-clear").addEventListener("click", () => {
      if (confirm("Clear the decisions you made in this browser for this search? Decisions already recorded with search.py review stay.")) {
        store.set(key, "{}"); drawCards(); drawDots();
      }
    });

    drawDots();
    drawCards();
  }

  function viewAbout() {
    const d = state.data;
    main.innerHTML = `<div class="prose">
      <h1>About</h1>
      <p>This visual dictionary helps researchers recognise energy infrastructure and other common features in satellite imagery. It covers ${plural(d.types.length, "infrastructure type")} in ${d.categories.length} categories, with ${plural(d.examples.length, "example location")} so far.</p>
      <p>The types include every kind of site covered by Global Energy Monitor's asset trackers, plus related features such as railways, jetties and ships. Example locations come from GEM tracker data, using only sites whose location GEM records as exact.</p>
      <h2>How to use it</h2>
      <ul>
        <li><strong>Browse</strong> shows every example as a card. Filter by category, country or GEM tracker, or use the search box.</li>
        <li><strong>A–Z index</strong> lists every infrastructure type alphabetically, including types that still need examples.</li>
        <li><strong>By category</strong> groups types by sector.</li>
        <li><strong>Map</strong> shows all examples on one world map.</li>
        <li>Each <strong>type page</strong> explains what to look for and shows a live satellite map of an example. Each <strong>example page</strong> has a full interactive map, a scale bar and links to view the site in other tools.</li>
        <li><strong>Add</strong> lets anyone propose a new example: frame it on the map, fill in the details and submit it for review.</li>
        <li><strong>Editing</strong> an example or a dictionary entry is limited to admins for now (people with write access to the GitHub repository), who sign in from the link at the foot of each page. Each example and entry page has a <strong>History</strong> of its saved versions, and an admin can restore any earlier one.</li>
        <li><strong>Identifier test</strong> shows how well Claude recognises coal mine components from this dictionary alone, on public-domain NAIP aerial imagery of known US examples.</li>
        <li><strong>Area search</strong> looks for new examples of a component inside a bounding box on NAIP imagery, ranked by a vision model that runs on your own computer. You accept or reject each find; accepted finds become new examples, and both kinds teach the next ranking.</li>
      </ul>
      <h2>Facilities and components</h2>
      <p>Most entries describe a whole facility, such as an underground coal mine. Some describe a <strong>component</strong> found inside a facility, such as a ventilation shaft or a methane flare. A component entry links to its parent facility, and a facility page lists its components. The coal mine components and their examples come from Global Energy Monitor's coal mine boundaries and methane sources research (version 1.0.1).</p>
      <p>Component examples can record a source date, an imagery date, the precision of the coordinates, and a confidence level. Examples tagged <em>needs imagery check</em> were identified on other imagery and have not yet been confirmed on the imagery shown here.</p>
      <h2>Imagery</h2>
      <p>No images are stored in this project. Maps stream <strong>${google.session ? "Google satellite imagery" : "Esri World Imagery"}</strong> live, with the provider's credit line on every map. Imagery dates and resolution vary by place, and detailed imagery is scarce over open sea.</p>
      <h2>Data</h2>
      <p>Example locations and facility names marked with a GEM ID come from <a href="https://globalenergymonitor.org" target="_blank" rel="noopener">Global Energy Monitor</a> trackers (CC BY 4.0). Place-name search and country auto-fill on the Add page use <a href="https://nominatim.openstreetmap.org" target="_blank" rel="noopener">OpenStreetMap Nominatim</a>.</p>
      <p class="entry-sub">Data built ${esc(d.generated)}.</p>
    </div>`;
  }

  // ---------- edit a dictionary entry (#/edit-type/<id>, admins only) ----------
  // Name, description, other names and visual cues. Submitting opens a GitHub issue labelled
  // edit-type with the whole taxonomy.csv row; the workflow applies it when an admin opens it.
  // #/edit-type/<id>?rev=<commit> fills the form from that earlier version, to restore it.
  function viewEditType(id) {
    const t = state.typeById[id];
    if (!t) return notFound();
    const back = `<div class="crumbs"><a href="#/type/${encodeURIComponent(t.id)}">← Back to the entry</a></div>`;
    if (!canEdit()) {
      main.innerHTML = `${back}<h1>Edit a dictionary entry</h1>
        <p class="lede">Editing is limited to admins for now. If you're one, <a href="#/admin">sign in</a> first.</p>`;
      return;
    }
    const params = new URLSearchParams(location.hash.split("?")[1] || "");
    const revId = (params.get("rev") || "").replace(/[^0-9a-f]/gi, "");
    const join = (a) => a.join("; ");
    const current = { type_id: t.id, name: t.name, category: t.category, gem_trackers: join(t.gem_trackers),
      also_called: join(t.also_called), description: t.description, visual_cues: join(t.visual_cues), parent_type: t.parent || "" };
    let base = Object.assign({}, current);   // the row the form starts from: current, or a restored version
    main.innerHTML = `${back}
      <h1>Edit a dictionary entry</h1>
      <p class="lede">Change the wording, then submit. GitHub opens with the fields you changed; press <em>Create</em> there and the change is applied automatically, and shows here in a few minutes. Every version is kept in the entry's history, so a change can be undone. ID <code>${esc(t.id)}</code> stays the same.</p>
      <form id="typeform" class="add-form type-form" autocomplete="off">
        <label>Name *<input name="name" required></label>
        <label>Definition<textarea name="description" rows="3"></textarea></label>
        <label>Also called<input name="also_called" placeholder="Other names, separated by semicolons"></label>
        <label>How to recognise it<textarea name="visual_cues" rows="7" placeholder="One visual cue per line"></textarea>
          <span class="hint">One cue per line. Each becomes a bullet under “How to recognise”.</span></label>
        <label>Why the change?<textarea name="reason" rows="2" placeholder="e.g. Added cues from the 2024 site survey"></textarea></label>
        <div class="add-actions"><button type="button" id="btn-submit" class="primary">Submit edit on GitHub</button></div>
        <p id="type-msg" class="hint"></p>
      </form>
      <section id="type-changes"></section>`;
    const form = main.querySelector("#typeform");
    const f = (n) => form.elements[n];
    const say = (msg, ok) => { const el = main.querySelector("#type-msg"); el.textContent = msg; el.className = "hint " + (ok ? "ok" : "warn"); };
    const lines = (s) => s.split(/\n|;/).map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean);
    function fill(r) {
      f("name").value = r.name || "";
      f("description").value = r.description || "";
      f("also_called").value = r.also_called || "";
      f("visual_cues").value = lines(r.visual_cues || "").join("\n");
    }
    function row() {
      return Object.assign({}, base, {
        name: f("name").value.replace(/\s+/g, " ").trim(),
        description: f("description").value.replace(/\s+/g, " ").trim(),
        also_called: lines(f("also_called").value).join("; "),
        visual_cues: lines(f("visual_cues").value).join("; "),
      });
    }
    const changes = (r) => TYPE_COLUMNS.filter((c) => String(current[c] ?? "") !== String(r[c] ?? "")).map((c) => [c, current[c], r[c]]);
    function preview() {
      const diff = changes(row());
      main.querySelector("#type-changes").innerHTML = diff.length ? `<h2>Changes</h2>
        <table class="rev-changes"><thead><tr><th>Field</th><th>Before</th><th>After</th></tr></thead><tbody>
        ${diff.map(([c, a, b]) => `<tr><td>${esc(c.replace(/_/g, " "))}</td><td>${a ? esc(a) : '<span class="muted">blank</span>'}</td><td>${b ? esc(b) : '<span class="muted">blank</span>'}</td></tr>`).join("")}
        </tbody></table>` : "";
    }
    fill(base);
    form.addEventListener("input", preview);

    if (revId) {
      say("Loading the earlier version…", true);
      fetchHistory("type", t.id).then((h) => {
        const v = h && h.versions.find((x) => x.sha.startsWith(revId));
        if (!main.contains(form)) return;
        if (!v) return say("Couldn't find that earlier version, so the form shows the current one.");
        base = Object.assign({}, current, v.row);
        fill(base);
        f("reason").value = `Restore the version of ${v.date.slice(0, 10)} (${v.sha.slice(0, 7)})`;
        preview();
        const n = changes(row()).length;
        say(n ? `Filled in with the version of ${v.date.slice(0, 10)}: ${plural(n, "field")} ${n === 1 ? "differs" : "differ"} from the current version. Check them, then submit.`
          : "That version is the same as the current one, so there's nothing to restore.", !!n);
      });
    }

    main.querySelector("#btn-submit").addEventListener("click", () => {
      const r = row();
      if (!r.name) return say("Before submitting: add a name.");
      const diff = changes(r);
      if (!diff.length) return say("Nothing has changed yet. Edit a field first.");
      const cell = (v) => (String(v ?? "") === "" ? "_(blank)_" : String(v).replace(/\|/g, "\\|").replace(/\s+/g, " "));
      const reason = f("reason").value.replace(/\s+/g, " ").trim();
      const body = [
        "Submitted from the visual dictionary's **Edit this entry** button.",
        "<!-- edit-type -->",
        "",
        `Dictionary entry \`${t.id}\`: **${t.name}**`,
        "",
        "| Field | Before | After |",
        "|---|---|---|",
        diff.map(([c, a, b]) => `| ${c} | ${cell(a)} | ${cell(b)} |`).join("\n"),
        "",
        reason ? "**Why:** " + reason + "\n" : "",
        "Opened by an admin, so the approval workflow applies it automatically and adds it to the entry's history.",
        "",
        "```csv",
        TYPE_COLUMNS.join(","),
        TYPE_COLUMNS.map((c) => csvCell(r[c])).join(","),
        "```",
      ].join("\n");
      const title = `Edit entry: ${t.name}`;
      window.open(`https://github.com/${REPO}/issues/new?labels=edit-type&title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}`, "_blank", "noopener");
      say(`GitHub opened in a new tab with ${plural(diff.length, "change")}. Press “Create” there: the change is applied automatically and shows here in a few minutes.`, true);
    });
  }

  function viewAdmin() {
    const tokenUrl = "https://github.com/settings/personal-access-tokens/new";
    main.innerHTML = `<div class="prose">
      <h1>Admin sign-in</h1>
      ${auth.login ? `
        <p class="lede">Signed in as <strong>${esc(auth.login)}</strong>${isAdmin()
          ? `, an admin of <code>${esc(REPO)}</code>. You can edit examples and dictionary entries, and restore earlier versions from their History.`
          : `. That account doesn't have write access to <code>${esc(REPO)}</code>, so editing stays off.`}</p>
        <p><button type="button" id="signout">Sign out</button></p>` : `
        <p class="lede">Editing examples and dictionary entries is limited to admins: people with write access to the GitHub repository <code>${esc(REPO)}</code>. Sign in with a GitHub token so the site can check that.</p>
        <ol>
          <li><a href="${tokenUrl}" target="_blank" rel="noopener">Create a fine-grained token on GitHub ↗</a>. Name it, for example, <em>Visual dictionary sign-in</em>, and pick an expiry. Under <strong>Repository access</strong> choose <strong>Public repositories</strong>, and don't add any permissions: the token only needs to read.</li>
          <li>Copy the token and paste it here.</li>
        </ol>
        <form id="signin" class="signin">
          <label>GitHub token<input id="token" type="password" autocomplete="off" spellcheck="false" placeholder="github_pat_…"></label>
          <button type="submit" class="primary">Sign in</button>
        </form>
        <p id="signin-msg" class="hint"></p>
        <p class="hint">The token lets the site see only your GitHub username and your role on this repository. It stays in this browser until you sign out, and is sent only to GitHub (api.github.com). Edits still go through GitHub: each one opens an issue that you create, and the approval workflow checks your role again before applying it.</p>`}
    </div>`;
    const out = main.querySelector("#signout");
    if (out) out.addEventListener("click", () => { signOut(); viewAdmin(); });
    const form = main.querySelector("#signin");
    if (!form) return;
    const msg = (text, warn) => { const el = main.querySelector("#signin-msg"); el.textContent = text; el.className = "hint" + (warn ? " warn" : ""); };
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      const token = main.querySelector("#token").value.trim();
      if (!token) return msg("Paste a token first.", true);
      msg("Checking with GitHub…");
      checkToken(token).then((r) => {
        store.set(AUTH_KEY, JSON.stringify({ token, login: r.login, role: r.role }));
        try { sessionStorage.setItem("vd-auth-checked", "1"); } catch (err) { /* ignore */ }
        setAuth(r);
        if (route().view === "admin") viewAdmin();
      }, (status) => msg(status === 401
        ? "GitHub didn't accept that token. Check you copied all of it and that it hasn't expired."
        : "Couldn't check the token with GitHub (" + status + "). Try again in a moment.", true));
    });
  }

  function notFound() {
    main.innerHTML = `<h1>Not found</h1><p class="empty">That page doesn't exist. <a href="#/">Back to browse</a>.</p>`;
  }

  // ---------- router ----------
  function route() {
    const parts = location.hash.replace(/^#\/?/, "").split("#")[0].split("?")[0].split("/");
    return { view: parts[0] || "browse", id: decodeURIComponent(parts[1] || "") };
  }

  function render() {
    if (observer) { observer.disconnect(); observer = null; }
    cleanup.forEach((fn) => fn());
    cleanup = [];
    maps.forEach((m) => m.remove());
    maps = [];
    const r = route();
    document.querySelectorAll(".tabs a").forEach((a) => {
      const v = a.dataset.view;
      a.classList.toggle("active", v === r.view || (v === "index" && (r.view === "type" || r.view === "edit-type")) || (v === "browse" && r.view === "example"));
    });
    switch (r.view) {
      case "browse": viewBrowse(); break;
      case "index": viewIndex(); break;
      case "categories": viewCategories(); break;
      case "map": viewMap(); break;
      case "type": viewType(r.id); break;
      case "edit-type": viewEditType(r.id); break;
      case "example": viewExample(r.id); break;
      case "add": viewAdd(); break;
      case "identifier": viewIdentifier(); break;
      case "area": viewArea(); break;
      case "about": viewAbout(); break;
      case "admin": viewAdmin(); break;
      default: notFound();
    }
  }

  let lastHash = null;
  window.addEventListener("hashchange", () => {
    const base = location.hash.split("#").slice(0, 2).join("#");
    const changedPage = base !== lastHash;
    lastHash = base;
    render();
    if (changedPage && !location.hash.split("#")[2]) window.scrollTo(0, 0);
  });

  // ---------- light / dark theme ----------
  // index.html applies the saved choice (or theme in config.js) before the page
  // draws; with neither, the site follows the device's light/dark setting.
  const themeBtn = document.getElementById("theme-toggle");
  const darkQuery = window.matchMedia("(prefers-color-scheme: dark)");
  const currentTheme = () => document.documentElement.dataset.theme || (darkQuery.matches ? "dark" : "light");
  function labelThemeButton() {
    const next = currentTheme() === "dark" ? "light" : "dark";
    themeBtn.textContent = next === "dark" ? "☾ Dark" : "☀ Light";
    themeBtn.title = themeBtn.ariaLabel = "Switch to " + next + " theme";
  }
  themeBtn.addEventListener("click", () => {
    const next = currentTheme() === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem("vd-theme", next); } catch (e) { /* private mode: still switches */ }
    labelThemeButton();
  });
  darkQuery.addEventListener("change", labelThemeButton);
  labelThemeButton();

  search.addEventListener("input", () => {
    state.query = search.value.trim();
    const v = route().view;
    if (v === "type" || v === "example" || v === "about" || v === "add" || v === "admin") location.hash = "#/";
    else render();
  });

  fetch("data/catalog.json", { cache: "no-cache" })   // check for a newer copy, so edits show at once
    .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
    .then((data) => {
      state.data = data;
      data.types.forEach((t) => (state.typeById[t.id] = t));
      data.categories.forEach((c) => (state.catById[c.id] = c));
      data.examples.forEach((e) => (state.exById[e.id] = e));
      data.gem_trackers.forEach((t) => (state.trackerById[t.id] = t));
      document.getElementById("generated").textContent = "· Updated " + data.generated.slice(0, 10);
      lastHash = location.hash.split("#").slice(0, 2).join("#");
      setAuth(savedAuth());
      return initImagery().then(render).then(recheckAuth);
    })
    .catch(() => {
      main.innerHTML = `<h1>No data yet</h1><p class="empty">Couldn't load <code>data/catalog.json</code>. Run <code>python3 scripts/build.py</code> and serve the <code>site/</code> folder.</p>`;
    });
})();
