import React, { useEffect, useRef, useState } from "react";

const STORAGE_KEY = "shaadiverse_venue_operations";

const emptyConfig = {
  address: "",
  latitude: null,
  longitude: null,
  geocodedAddress: "",
  photos: [],
  warmTables: [],
  coldTables: [],
};

function readConfig() {
  try {
    return { ...emptyConfig, ...(JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") || {}) };
  } catch {
    return emptyConfig;
  }
}

function parseTables(value) {
  const values = String(value || "").split(/[,;\s]+/).map((item) => Number(item)).filter((item) => Number.isInteger(item) && item >= 1 && item <= 50);
  return [...new Set(values)].sort((a, b) => a - b);
}

export default function VenueOperations({ apiKey, admin = false, db = null }) {
  const [config, setConfig] = useState(readConfig);
  const [address, setAddress] = useState(config.address || "");
  const [locationStatus, setLocationStatus] = useState("");
  const [weatherStatus, setWeatherStatus] = useState("");
  const [weather, setWeather] = useState(null);
  const [photo, setPhoto] = useState(config.photos?.[0]?.dataUrl || "");
  const [marks, setMarks] = useState(config.photos?.[0]?.marks || []);
  const [markSide, setMarkSide] = useState("North");
  const [markTables, setMarkTables] = useState("");
  const [busy, setBusy] = useState(false);
  const [tablePreference, setTablePreference] = useState(localStorage.getItem("shaadiverse_table_comfort") || "none");
  const imageRef = useRef(null);

  const save = (next) => {
    setConfig(next);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    if (db) db.from("venue_operations").upsert({ id: 1, config: next, updated_at: new Date().toISOString() }).then(({ error }) => {
      if (error) setLocationStatus((current) => `${current}${current ? " " : ""}Shared save warning: ${error.message}`);
    });
  };

  const chooseTablePreference = (preference) => {
    setTablePreference(preference);
    localStorage.setItem("shaadiverse_table_comfort", preference);
  };

  const loadWeather = async (latitude, longitude) => {
    setWeatherStatus("");
    setWeather(null);
    if (!apiKey) {
      setWeatherStatus("Google API key is not configured.");
      return;
    }
    const response = await fetch(`https://weather.googleapis.com/v1/currentConditions:lookup?location.latitude=${encodeURIComponent(latitude)}&location.longitude=${encodeURIComponent(longitude)}&key=${encodeURIComponent(apiKey)}`);
    const payload = await response.json();
    if (!response.ok) throw new Error(payload?.error?.message || `Weather request failed (${response.status}).`);
    setWeather(payload);
  };

  const geocode = async () => {
    if (!address.trim()) {
      setLocationStatus("Enter the wedding hall address.");
      return;
    }
    if (!apiKey) {
      setLocationStatus("Google API key is not configured.");
      return;
    }
    setBusy(true);
    setLocationStatus("");
    setWeatherStatus("");
    try {
      const response = await fetch(`https://maps.googleapis.com/maps/api/geocode/json?address=${encodeURIComponent(address.trim())}&key=${encodeURIComponent(apiKey)}`);
      const payload = await response.json();
      if (!response.ok || payload.status !== "OK" || !payload.results?.length) {
        throw new Error(payload.error_message || payload.status || `Geocoding failed (${response.status}).`);
      }
      const result = payload.results[0];
      const latitude = result.geometry.location.lat;
      const longitude = result.geometry.location.lng;
      const next = { ...config, address: address.trim(), latitude, longitude, geocodedAddress: result.formatted_address };
      save(next);
      setLocationStatus(`Located: ${result.formatted_address} (${latitude}, ${longitude})`);
      await loadWeather(latitude, longitude);
    } catch (error) {
      setLocationStatus(error.message || "Could not geocode the location.");
    } finally {
      setBusy(false);
    }
  };

  const refreshWeather = async () => {
    if (!config.latitude || !config.longitude) return setWeatherStatus("Geocode the hall location first.");
    setWeatherStatus("");
    try {
      await loadWeather(config.latitude, config.longitude);
    } catch (error) {
      setWeatherStatus(error.message || "Could not load weather.");
    }
  };

  useEffect(() => {
    if (db) {
      db.from("venue_operations").select("config").eq("id", 1).maybeSingle().then(({ data }) => {
        if (!data?.config) return;
        const shared = { ...emptyConfig, ...data.config };
        setConfig(shared);
        setAddress(shared.address || "");
        setPhoto(shared.photos?.[0]?.dataUrl || "");
        setMarks(shared.photos?.[0]?.marks || []);
        if (shared.latitude != null && shared.longitude != null) {
          loadWeather(shared.latitude, shared.longitude).catch((error) => setWeatherStatus(error.message));
        }
      });
      return;
    }
    if (config.latitude != null && config.longitude != null) {
      loadWeather(config.latitude, config.longitude).catch((error) => setWeatherStatus(error.message));
    }
  }, []);

  const resizePhoto = (file) => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      const image = new Image();
      image.onerror = reject;
      image.onload = () => {
        const maxWidth = 1200;
        const scale = Math.min(1, maxWidth / image.width);
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(image.width * scale);
        canvas.height = Math.round(image.height * scale);
        canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL("image/jpeg", 0.82));
      };
      image.src = reader.result;
    };
    reader.readAsDataURL(file);
  });

  const uploadPhoto = async (event) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) {
      setLocationStatus("Choose a JPEG, PNG or WebP hall photo.");
      return;
    }
    try {
      const dataUrl = await resizePhoto(file);
      setPhoto(dataUrl);
      setMarks([]);
    } catch {
      setLocationStatus("Could not read the hall photo.");
    }
  };

  const markWindow = (event) => {
    if (!admin || !imageRef.current) return;
    const rect = imageRef.current.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    setMarks((current) => [...current, { x, y, side: markSide, tables: parseTables(markTables) }]);
  };

  const savePhotoAndWarmth = () => {
    if (!photo) return setLocationStatus("Upload a hall photo first.");
    const photos = [{ dataUrl: photo, marks }];
    const temperature = Number(weather?.temperature?.degrees);
    const condition = weather?.weatherCondition?.type || "";
    const wind = Number(weather?.wind?.speed?.value);
    const sunny = ["CLEAR", "MOSTLY_CLEAR", "PARTLY_CLOUDY"].includes(condition);
    const warm = Number.isFinite(temperature) && temperature >= 26 && sunny;
    const cold = (Number.isFinite(temperature) && temperature <= 22) || (Number.isFinite(wind) && wind >= 20);
    const warmTables = warm ? [...new Set(marks.flatMap((mark) => mark.tables))].sort((a, b) => a - b) : [];
    const coldTables = cold ? [...new Set(marks.flatMap((mark) => mark.tables))].sort((a, b) => a - b) : [];
    const next = { ...config, photos, warmTables, coldTables };
    save(next);
    setLocationStatus("Hall photo, windows and table warmth saved.");
  };

  const temperature = weather?.temperature?.degrees;
  const description = weather?.weatherCondition?.description?.text;

  return (
    <section className={`card venue-operations${admin ? " venue-admin" : ""}`}>
      <h2>Wedding hall location and comfort</h2>
      <div className="venue-address">
        <label>Wedding hall address/location
          <input value={address} onChange={(event) => setAddress(event.target.value)} placeholder="Wedding hall name, area, city" disabled={!admin && busy} />
        </label>
        {admin && <button type="button" onClick={geocode} disabled={busy}>{busy ? "Locating..." : "Locate hall"}</button>}
      </div>
      {locationStatus && <p className="venue-status" role="status">{locationStatus}</p>}
      {weatherStatus && <p className="temperature-warning" role="alert">{weatherStatus}</p>}

      {weather && (
        <div className="venue-weather-summary">
          <div><strong>{description || "Current weather"}</strong><b>{temperature ?? "—"} °C</b></div>
          <div><span>Feels like</span><b>{weather.feelsLikeTemperature?.degrees ?? "—"} °C</b></div>
          <div><span>Wind</span><b>{weather.wind?.speed?.value ?? "—"} km/h</b></div>
          <div><span>Humidity</span><b>{weather.relativeHumidity ?? "—"}%</b></div>
        </div>
      )}
      {!admin && weather && <button type="button" className="secondary-button" onClick={refreshWeather}>Refresh weather</button>}

      {admin && <>
        <h3>Hall photos and windows</h3>
        <p className="small-note">Automatic window recognition is not reliable without an approved vision model. Upload a photo, select a wall direction and affected table numbers, then click each window.</p>
        <input type="file" accept="image/jpeg,image/png,image/webp" onChange={uploadPhoto} />
        {photo && <>
          <div className="window-mark-controls">
            <label>Window wall
              <select value={markSide} onChange={(event) => setMarkSide(event.target.value)}>
                {["North", "South", "East", "West"].map((side) => <option key={side}>{side}</option>)}
              </select>
            </label>
            <label>Affected table numbers
              <input value={markTables} onChange={(event) => setMarkTables(event.target.value)} placeholder="e.g. 1, 2, 3" />
            </label>
          </div>
          <div className="hall-photo-marking">
            <img ref={imageRef} src={photo} alt="Uploaded wedding hall" onClick={markWindow} />
            {marks.map((mark, index) => <span key={index} className="window-marker" style={{ left: `${mark.x * 100}%`, top: `${mark.y * 100}%` }} title={`${mark.side}: tables ${mark.tables.join(", ")}`}>W</span>)}
          </div>
          <div className="mark-list">{marks.map((mark, index) => <span key={index}>{mark.side} · Tables {mark.tables.join(", ") || "none"} <button type="button" onClick={() => setMarks((current) => current.filter((_, itemIndex) => itemIndex !== index))}>Remove</button></span>)}</div>
          <button type="button" onClick={savePhotoAndWarmth}>Save window and warmth configuration</button>
        </>}
      </>}

      {!admin && (config.warmTables?.length > 0 || config.coldTables?.length > 0) && (
        <div className="venue-table-status">
          {config.warmTables.length > 0 && <p><b>Warm window tables:</b> {config.warmTables.join(", ")}</p>}
          {config.coldTables.length > 0 && <p><b>Cool/draught window tables:</b> {config.coldTables.join(", ")}</p>}
          <div className="comfort-choice" aria-label="Table comfort preference">
            <button type="button" className={tablePreference === "warm" ? "selected" : ""} onClick={() => chooseTablePreference("warm")}>Choose warm tables</button>
            <button type="button" className={tablePreference === "cold" ? "selected" : ""} onClick={() => chooseTablePreference("cold")}>Choose cool tables</button>
            <button type="button" className={tablePreference === "none" ? "selected" : ""} onClick={() => chooseTablePreference("none")}>No comfort preference</button>
          </div>
          <p className="small-note">These classifications are based on current weather and admin-marked windows. Guests can still choose their preferred tables on the RSVP map.</p>
        </div>
      )}
    </section>
  );
}

