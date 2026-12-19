import React, { useCallback, useEffect, useRef, useState } from "react";

export default function SeatPovViewer({ src, chairName }) {
  const frameRef = useRef(null);
  const frameLoaded = useRef(false);
  const [message, setMessage] = useState("Loading seat-level view…");

  const requestSeatView = useCallback(() => {
    frameRef.current?.contentWindow?.postMessage({ type: "seat-pov", chairName }, "*");
  }, [chairName]);

  useEffect(() => {
    if (frameLoaded.current) requestSeatView();
  }, [requestSeatView]);

  useEffect(() => {
    const handleMessage = (event) => {
      if (event.source !== frameRef.current?.contentWindow || event.origin !== "null") return;
      if (event.data?.type === "seat-pov-ready") setMessage("");
      if (event.data?.type === "seat-pov-error") setMessage(event.data.message);
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, []);

  return (
    <div className="seat-pov-viewer">
      {message && <p className="glb-status">{message}</p>}
      <iframe
        ref={frameRef}
        src={src}
        title={`View from ${chairName}`}
        className="seat-pov-frame"
        sandbox="allow-scripts"
        allow="fullscreen"
        onLoad={() => {
          frameLoaded.current = true;
          requestSeatView();
        }}
      />
    </div>
  );
}
