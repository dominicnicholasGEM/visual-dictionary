/* Site settings. Edit this file, not app.js, to configure the site.
 * Everything here is visible to anyone who opens the site, so put only
 * public, restricted keys in it.
 */
window.VD_CONFIG = {
  // GitHub repository that receives new examples submitted from the #/add page.
  repo: "YOUR-ORG/visual-dictionary", // TODO: set to this repository, e.g. "my-org/visual-dictionary"

  // Satellite imagery provider: "google" or "esri".
  // "google" needs googleMapsApiKey below. Without a key, or if Google can't be
  // reached, the site falls back to Esri and says so on each map.
  // To compare providers without editing this file, add ?imagery=esri or
  // ?imagery=google to the address, e.g. http://localhost:8765/?imagery=esri#/map
  imagery: "google",

  // Google Maps Platform API key with the Map Tiles API enabled. Restrict it to
  // this site's address (HTTP referrer) and to the Map Tiles API, and set a quota.
  googleMapsApiKey: "",

  // Optional ArcGIS Location Platform key for Esri's keyed endpoint
  // (recommended before heavy or public use). Leave "" for the public one.
  esriApiKey: "",
};
