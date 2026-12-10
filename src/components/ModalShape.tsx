import { useEffect, useMemo, useRef, useState } from "react";
import {
  add,
  coordinates,
  dot,
  origin,
  planeCoordinates,
  scale,
  subtract,
  type PlaneKind,
  type Point3,
} from "../domain/geometry";
import type { ModalResult, Mode } from "../solver/modalResult";

type Projection = PlaneKind | "3D";
const animationPeriod = 1800;
const initialAmplitude = 0.18;
const maximumAmplitude = 0.5;

export default function ModalShape({
  result,
  mode,
  playing,
  setPlaying,
}: {
  result: ModalResult;
  mode: Mode;
  playing: boolean;
  setPlaying: (playing: boolean) => void;
}) {
  const [plane, setPlane] = useState<Projection>("XZ");
  const [azimuth, setAzimuth] = useState(55);
  const [elevation, setElevation] = useState(30);
  const [amplitude, setAmplitude] = useState(initialAmplitude);
  const [phase, updatePhase] = useState(0);
  const phaseRef = useRef(0);
  const { input } = result;

  useEffect(() => {
    phaseRef.current = 0;
    updatePhase(0);
  }, [mode.number]);
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let started: number | null = null;
    const initial = phaseRef.current;
    const tick = (now: number) => {
      started ??= now;
      phaseRef.current = (initial + (now - started) / animationPeriod) % 1;
      updatePhase(phaseRef.current);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, mode.number]);

  const camera = useMemo(() => {
    const anchor = input.nodes[0];
    const extent = result.length;
    const center = input.nodes.reduce(
      (sum, n) => add(sum, scale(subtract(n, anchor), 1 / input.nodes.length)),
      origin,
    );
    const a = (azimuth * Math.PI) / 180,
      e = (elevation * Math.PI) / 180;
    const direction = {
      x: Math.cos(e) * Math.cos(a),
      y: Math.cos(e) * Math.sin(a),
      z: Math.sin(e),
    };
    const right = { x: -Math.sin(a), y: Math.cos(a), z: 0 };
    const up = {
      x: -Math.sin(e) * Math.cos(a),
      y: -Math.sin(e) * Math.sin(a),
      z: Math.cos(e),
    };
    const project = (local: Point3) => {
      const q = subtract(local, center);
      if (plane !== "3D") {
        const [u, v] = planeCoordinates[plane];
        return { u: q[u], v: q[v] };
      }
      const factor = 5 / (5 - dot(q, direction) / extent);
      return { u: factor * dot(q, right), v: factor * dot(q, up) };
    };
    let minU = 0,
      maxU = 0,
      minV = 0,
      maxV = 0;
    const include = (point: { u: number; v: number }) => {
      minU = Math.min(minU, point.u);
      maxU = Math.max(maxU, point.u);
      minV = Math.min(minV, point.v);
      maxV = Math.max(maxV, point.v);
    };
    // A single bounding volume encloses every phase, mode and allowed
    // amplitude. Its projected corners determine the fixed camera framing.
    const lower = { ...origin },
      upper = { ...origin };
    for (const n of input.nodes) {
      const local = subtract(n, anchor);
      for (const axis of coordinates) {
        lower[axis] = Math.min(lower[axis], local[axis]);
        upper[axis] = Math.max(upper[axis], local[axis]);
      }
    }
    const padding = maximumAmplitude * extent;
    for (const x of [lower.x - padding, upper.x + padding])
      for (const y of [lower.y - padding, upper.y + padding])
        for (const z of [lower.z - padding, upper.z + padding])
          include(project({ x, y, z }));
    const zoom = 1 / Math.max((maxU - minU) / 460, (maxV - minV) / 190);
    return (local: Point3) => {
      const { u, v } = project(local);
      return {
        x: 250 + zoom * (u - (minU + maxU) / 2),
        y: 115 - zoom * (v - (minV + maxV) / 2),
      };
    };
  }, [azimuth, elevation, input, plane, result.length]);

  const local = useMemo(
    () => input.nodes.map((n) => subtract(n, input.nodes[0])),
    [input],
  );
  const base = useMemo(() => local.map(camera), [local, camera]);
  const factor = amplitude * result.length * Math.cos(2 * Math.PI * phase);
  const deformed = local.map((point, i) => {
    const q = mode.shape[i + 1];
    return camera(add(point, scale({ x: q.ux, y: q.uy, z: q.uz }, factor)));
  });
  const path = (points: { x: number; y: number }[]) =>
    input.elements
      .map(({ start, end }) => {
        const a = points[start - 1],
          b = points[end - 1];
        return `M ${a.x.toFixed(2)} ${a.y.toFixed(2)} L ${b.x.toFixed(2)} ${b.y.toFixed(2)}`;
      })
      .join(" ");
  const reference = useMemo(() => path(base), [base, input]);
  return (
    <div>
      <div className="modal-view-controls">
        {input.project.mode === "spatial" && (
          <label>
            Vista da forma{" "}
            <select
              value={plane}
              onChange={(event) => setPlane(event.target.value as Projection)}
            >
              <option value="XY">Planta XY</option>
              <option value="XZ">Elevação XZ</option>
              <option value="YZ">Elevação YZ</option>
              <option value="3D">Perspectiva</option>
            </select>
          </label>
        )}
        <button onClick={() => setPlaying(!playing)}>
          {playing ? "Pausar animação" : "Reproduzir animação"}
        </button>
        <label>
          Ampliação gráfica{" "}
          <input
            aria-label="Ampliação gráfica"
            type="range"
            min={0.02}
            max={maximumAmplitude}
            step={0.01}
            value={amplitude}
            onChange={(event) => setAmplitude(Number(event.target.value))}
          />
          <span>{Math.round(amplitude * 100)}% de L</span>
        </label>
        {plane === "3D" && (
          <>
            <label>
              Azimute{" "}
              <input
                type="range"
                min={-180}
                max={180}
                value={azimuth}
                onChange={(event) => setAzimuth(+event.target.value)}
              />
            </label>
            <label>
              Elevação da câmera{" "}
              <input
                type="range"
                min={-80}
                max={80}
                value={elevation}
                onChange={(event) => setElevation(+event.target.value)}
              />
            </label>
          </>
        )}
      </div>
      <svg
        className="modal-shape"
        role="img"
        aria-label={`Forma modal ${mode.number} ${plane === "3D" ? "em perspectiva" : `no plano ${plane}`}`}
        viewBox="0 0 500 230"
      >
        <path className="modal-shape-reference" fill="none" d={reference} />
        <path className="modal-shape-displacement" d={path(deformed)} />
        <g className="modal-shape-displacement">
          {input.nodes.flatMap(({ number, objectId }) => {
            if (!objectId) return [];
            const a = base[number - 1],
              b = deformed[number - 1];
            return [
              <g key={number}>
                <line
                  className="modal-shape-reference"
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                />
                <circle cx={b.x} cy={b.y} r="3" />
              </g>,
            ];
          })}
        </g>
      </svg>
    </div>
  );
}
