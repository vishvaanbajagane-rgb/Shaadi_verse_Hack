import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const ZONE_COLORS = { stage: "#54a86b", middle: "#e1a632", last: "#4b8fc1" };

export default function HallGlbViewer({ src, tableConfig = [], zones = [], heatmap, onSelect, onSeatSelect, onSeatView, allowedChairs = null, onBlockedClick = null }) {
  const hostRef = useRef(null);
  const selectRef = useRef(onSelect);
  const seatSelectRef = useRef(onSeatSelect);
  const seatViewRef = useRef(onSeatView);
  const allowedRef = useRef(allowedChairs);
  const blockedRef = useRef(onBlockedClick);
  const materialsRef = useRef([]);
  const modelRef = useRef(null);
  const ringGroupRef = useRef(null);
  const [status, setStatus] = useState("waiting");

  useEffect(() => {
    selectRef.current = onSelect;
    seatSelectRef.current = onSeatSelect;
    seatViewRef.current = onSeatView;
    allowedRef.current = allowedChairs;
    blockedRef.current = onBlockedClick;
  }, [onSelect, onSeatSelect, onSeatView, allowedChairs, onBlockedClick]);

  useEffect(() => {
    const model = modelRef.current;
    const ringGroup = ringGroupRef.current;
    if (!model || !ringGroup) return;
    while (ringGroup.children.length) {
      const child = ringGroup.children.pop();
      child.geometry?.dispose();
      child.material?.dispose();
    }
    if (!allowedChairs) return;
    Object.keys(allowedChairs).forEach((chairName) => {
      const chairObj = model.getObjectByName(chairName);
      if (!chairObj) return;
      const bounds = new THREE.Box3().setFromObject(chairObj);
      if (bounds.isEmpty()) return;
      const center = bounds.getCenter(new THREE.Vector3());
      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.32, 0.06, 8, 24),
        new THREE.MeshBasicMaterial({ color: "#d4a938" })
      );
      ring.position.set(center.x, bounds.max.y + 0.2, center.z);
      ring.rotation.x = -Math.PI / 2;
      ringGroup.add(ring);
    });
  }, [allowedChairs, status]);

  useEffect(() => {
    const zoneById = new Map(zones.map((zone) => [zone.id, zone]));
    materialsRef.current.forEach(({ config, clones, originalColors }) => {
      const zone = zoneById.get(config.zone_id);
      const color = heatmap && zone ? ZONE_COLORS[zone.id] : null;
      clones.forEach((material, index) => {
        if (material.color) material.color.set(color || originalColors[index]);
      });
    });
  }, [heatmap, tableConfig, zones, status]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !src) {
      setStatus("waiting");
      return undefined;
    }

    let disposed = false;
    let frame = 0;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color("#f7f6f1");
    const camera = new THREE.PerspectiveCamera(55, 1, 0.05, 600);
    camera.position.set(0, 30, 36);
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    } catch (error) {
      console.error("WebGL is unavailable for the wedding hall viewer", error);
      setStatus("error");
      return undefined;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.setSize(host.clientWidth, host.clientHeight);
    host.replaceChildren(renderer.domElement);

    scene.add(new THREE.HemisphereLight("#ffffff", "#7d806f", 2.2));
    const keyLight = new THREE.DirectionalLight("#fff5df", 2.4);
    keyLight.position.set(8, 15, 10);
    scene.add(keyLight);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.minDistance = 3;
    controls.maxDistance = 140;
    controls.target.set(0, 0, -8);

    const configByObject = new Map(
      tableConfig.filter((row) => row.glb_object_name)
        .map((row) => [row.glb_object_name, row])
    );
    const configById = new Map(tableConfig.map((row) => [row.table_id, row]));
    const seatByObject = new Map();
    tableConfig.forEach((row) => {
      Object.entries(row.glb_seat_objects || {}).forEach(([seatNumber, objectName]) => {
        if (objectName) seatByObject.set(objectName, { table_id: row.table_id, seat: Number(seatNumber) });
      });
    });
    const selectable = [];
    const chairSelectable = [];
    const restoreMaterials = [];
    const chairNodeFor = (object) => {
      let node = object;
      while (node && !/^Table_[LR]\d+_Chair_\d+$/.test(node.name)) node = node.parent;
      return node || null;
    };
    const mappedSeatNodeFor = (object) => {
      let node = object;
      while (node && !seatByObject.has(node.name)) node = node.parent;
      return node || null;
    };
    const mappedConfigFor = (object) => {
      let node = object;
      while (node && !configByObject.has(node.name)) node = node.parent;
      return node ? configByObject.get(node.name) : null;
    };
    const loader = new GLTFLoader();
    setStatus("loading");

    loader.load(src, (gltf) => {
      if (disposed) return;
      const model = gltf.scene;
      modelRef.current = model;
      const ringGroup = new THREE.Group();
      ringGroupRef.current = ringGroup;
      scene.add(model);
      scene.add(ringGroup);
      model.updateMatrixWorld(true);
      model.traverse((object) => {
        if (/^Table_[LR]\d+_Chair_\d+$/.test(object.name)) chairSelectable.push(object);
        const seatNode = mappedSeatNodeFor(object);
        const seat = seatNode ? seatByObject.get(seatNode.name) : null;
        const config = seat ? configById.get(seat.table_id) : mappedConfigFor(object);
        if (!config || !object.isMesh) return;
        selectable.push({ object, tableId: config.table_id, seatNumber: seat?.seat });
        const original = Array.isArray(object.material) ? object.material : [object.material];
        const clones = original.map((material) => material.clone());
        const row = {
          config,
          object,
          original,
          clones,
          originalColors: original.map((material) => material.color?.getHexString() || "ffffff"),
        };
        restoreMaterials.push(row);
        const zone = zones.find((item) => item.id === config.zone_id);
        const zoneColor = heatmap && zone ? ZONE_COLORS[zone.id] : null;
        clones.forEach((material) => {
          if (zoneColor && material.color) material.color.set(zoneColor);
        });
        object.material = Array.isArray(object.material) ? clones : clones[0];
      });
      materialsRef.current = restoreMaterials;

      for (const config of tableConfig) {
        if (!config.glb_object_name || !config.step_free_route || config.circulation_clearance_cm < 90) continue;
        const object = model.getObjectByName(config.glb_object_name);
        if (!object) continue;
        const bounds = new THREE.Box3().setFromObject(object);
        if (bounds.isEmpty()) continue;
        const marker = new THREE.Mesh(
          new THREE.TorusGeometry(0.24, 0.055, 8, 24),
          new THREE.MeshBasicMaterial({ color: "#247a43" })
        );
        marker.position.set(bounds.getCenter(new THREE.Vector3()).x, bounds.max.y + 0.15, bounds.getCenter(new THREE.Vector3()).z);
        marker.rotation.x = -Math.PI / 2;
        scene.add(marker);
      }

      setStatus(selectable.length || chairSelectable.length ? "ready" : "unmapped");
    }, undefined, (error) => {
      if (!disposed) {
        console.error("Could not load wedding hall GLB", error);
        setStatus("error");
      }
    });

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const handleClick = (event) => {
      if (!selectable.length && !chairSelectable.length) return;
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(((event.clientX - rect.left) / rect.width) * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(pointer, camera);
      const targets = [...selectable.map((item) => item.object), ...chairSelectable];
      const hit = raycaster.intersectObjects(targets, true)[0];
      if (!hit) return;
      const allowed = allowedRef.current;
      const chairNode = chairNodeFor(hit.object);
      if (chairNode) {
        if (allowed) {
          const match = allowed[chairNode.name];
          if (!match) {
            blockedRef.current?.(chairNode.name);
            return;
          }
          seatViewRef.current?.(chairNode.name);
          selectRef.current?.(match.tableId);
          seatSelectRef.current?.(match.tableId, match.seatNumber, chairNode.name);
          return;
        }
        seatViewRef.current?.(chairNode.name);
        const seat = seatByObject.get(chairNode.name);
        const config = seat ? configById.get(seat.table_id) : null;
        if (seat && config) {
          selectRef.current(config.table_id);
          seatSelectRef.current?.(config.table_id, seat.seat, chairNode.name);
        }
        return;
      }
      if (allowed) {
        blockedRef.current?.();
        return;
      }
      const seatNode = mappedSeatNodeFor(hit.object);
      const seat = seatNode ? seatByObject.get(seatNode.name) : null;
      const config = seat ? configById.get(seat.table_id) : mappedConfigFor(hit.object);
      if (seat && config) {
        selectRef.current(config.table_id);
        seatSelectRef.current?.(config.table_id, seat.seat, seatNode.name);
      } else if (config) {
        selectRef.current(config.table_id);
      }
    };
    renderer.domElement.addEventListener("click", handleClick);

    const resizeObserver = new ResizeObserver(() => {
      if (disposed) return;
      const width = Math.max(host.clientWidth, 1);
      const height = Math.max(host.clientHeight, 1);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      renderer.setSize(width, height);
    });
    resizeObserver.observe(host);

    const render = () => {
      if (disposed) return;
      controls.update();
      renderer.render(scene, camera);
      frame = window.requestAnimationFrame(render);
    };
    render();

    return () => {
      disposed = true;
      window.cancelAnimationFrame(frame);
      resizeObserver.disconnect();
      renderer.domElement.removeEventListener("click", handleClick);
      controls.dispose();
      modelRef.current = null;
      ringGroupRef.current = null;
      materialsRef.current = [];
      restoreMaterials.forEach(({ original, clones }) => {
        clones.forEach((material) => material.dispose());
        original.forEach((material) => material.dispose());
      });
      scene.traverse((object) => {
        if (object.isMesh) {
          object.geometry.dispose();
          if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
          else object.material.dispose();
        }
      });
      renderer.dispose();
      host.replaceChildren();
    };
  }, [src, tableConfig]);

  return (
    <div className="glb-viewer-wrap">
      {!src ? (
        <div className="glb-viewer-message">Add the wedding hall GLB URL after upload. The current seating map remains available below.</div>
      ) : (
        <>
          <div className="glb-viewer" ref={hostRef} role="application" aria-label="Interactive wedding hall model" />
          {status === "loading" && <p className="glb-status">Loading hall model…</p>}
          {status === "error" && <p className="glb-status error">Could not load the hall GLB. Check the URL and CORS settings.</p>}
          {status === "unmapped" && <p className="glb-status">Model loaded. Set table object names in table mapping to enable selection.</p>}
        </>
      )}
      <div className="glb-legend">
        <span><i style={{ background: ZONE_COLORS.stage }} />Stage</span>
        <span><i style={{ background: ZONE_COLORS.middle }} />Middle</span>
        <span><i style={{ background: ZONE_COLORS.last }} />Last</span>
        <span><i className="access-marker" />Verified step-free access</span>
      </div>
    </div>
  );
}
