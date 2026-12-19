import React, { useEffect, useState } from "react";

const DEFAULT_LOCATION = { latitude: "28.6139", longitude: "77.2090" };

export default function VenueWeatherElevation({ apiKey }) {
  const [latitude, setLatitude] = useState(DEFAULT_LOCATION.latitude);
  const [longitude, setLongitude] = useState(DEFAULT_LOCATION.longitude);
  const [weather, setWeather] = useState(null);
  const [elevation, setElevation] = useState(null);
  const [weatherError, setWeatherError] = useState("");
  const [elevationError, setElevationError] = useState("");
  const [loading, setLoading] = useState(false);

  const loadConditions = async (lat = latitude, lng = longitude) => {
    const parsedLat = Number(lat);
    const parsedLng = Number(lng);
    if (!Number.isFinite(parsedLat) || !Number.isFinite(parsedLng) || parsedLat < -90 || parsedLat > 90 || parsedLng < -180 || parsedLng > 180) {
      setWeatherError("Enter a valid latitude (-90 to 90) and longitude (-180 to 180).");
      setElevationError("");
      return;
    }
    if (!apiKey) {
      setWeatherError("Google Maps API key is not configured.");
      setElevationError("Google Maps API key is not configured.");
      return;
    }

    setLoading(true);
    setWeatherError("");
    setElevationError("");

    try {
      const weatherUrl = `https://weather.googleapis.com/v1/currentConditions:lookup?location.latitude=${encodeURIComponent(parsedLat)}&location.longitude=${encodeURIComponent(parsedLng)}&key=${encodeURIComponent(apiKey)}`;
      const weatherResponse = await fetch(weatherUrl);
      const weatherPayload = await weatherResponse.json();
      if (!weatherResponse.ok) throw new Error(weatherPayload?.error?.message || `Weather request failed (${weatherResponse.status}).`);
      setWeather(weatherPayload);
    } catch (error) {
      setWeather(null);
      setWeatherError(error.message || "Could not load weather.");
    }

    try {
      const elevationUrl = `https://maps.googleapis.com/maps/api/elevation/json?locations=${encodeURIComponent(parsedLat)},${encodeURIComponent(parsedLng)}&key=${encodeURIComponent(apiKey)}`;
      const elevationResponse = await fetch(elevationUrl);
      const elevationPayload = await elevationResponse.json();
      if (!elevationResponse.ok || elevationPayload.status !== "OK") {
        throw new Error(elevationPayload.error_message || elevationPayload.status || `Elevation request failed (${elevationResponse.status}).`);
      }
      setElevation(elevationPayload.results?.[0]?.elevation ?? null);
    } catch (error) {
      setElevation(null);
      setElevationError(error.message || "Could not load elevation.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadConditions(DEFAULT_LOCATION.latitude, DEFAULT_LOCATION.longitude);
  }, [apiKey]);

  const useCurrentLocation = () => {
    if (!navigator.geolocation) {
      setWeatherError("Browser geolocation is not available.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const lat = String(position.coords.latitude);
        const lng = String(position.coords.longitude);
        setLatitude(lat);
        setLongitude(lng);
        loadConditions(lat, lng);
      },
      (error) => setWeatherError(error.message || "Could not get your location."),
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  return (
    <section className="card venue-weather">
      <h2>Venue weather and elevation</h2>
      <p className="small-note">Enter venue coordinates or use the current device location.</p>
      <div className="venue-coordinate-grid">
        <label>Latitude
          <input value={latitude} onChange={(event) => setLatitude(event.target.value)} inputMode="decimal" />
        </label>
        <label>Longitude
          <input value={longitude} onChange={(event) => setLongitude(event.target.value)} inputMode="decimal" />
        </label>
      </div>
      <div className="venue-actions">
        <button type="button" onClick={() => loadConditions()} disabled={loading}>{loading ? "Loading..." : "Get conditions"}</button>
        <button type="button" className="secondary-button" onClick={useCurrentLocation} disabled={loading}>Use my location</button>
      </div>

      {weatherError && <p className="temperature-warning" role="alert">{weatherError}</p>}
      {elevationError && <p className="temperature-warning" role="alert">{elevationError}</p>}

      {weather && (
        <div className="venue-condition-grid">
          <article>
            <strong>{weather.weatherCondition?.description?.text || "Weather"}</strong>
            <span>{weather.temperature?.degrees ?? "—"} °C</span>
            <small>Feels like {weather.feelsLikeTemperature?.degrees ?? "—"} °C</small>
          </article>
          <article>
            <strong>Wind</strong>
            <span>{weather.wind?.speed?.value ?? "—"} km/h</span>
            <small>{weather.wind?.direction?.cardinal || "Direction unavailable"}</small>
          </article>
          <article>
            <strong>Humidity</strong>
            <span>{weather.relativeHumidity ?? "—"}%</span>
            <small>Visibility {weather.visibility?.distance ?? "—"} km</small>
          </article>
        </div>
      )}

      {elevation !== null && (
        <p className="venue-elevation"><b>Elevation:</b> {Number(elevation).toFixed(1)} metres</p>
      )}
    </section>
  );
}
