import * as THREE from "three";

/**
 * Wrap-around sport sunglasses in the head's frame (x right, y up, z back; face along −z), sized
 * for head scale `s`. The shield follows an ellipse round the face about 2 cm ahead of the eyes,
 * dips under each eye, rises over the nose and sweeps up at the temples, and tilts its lower
 * edge in towards the cheeks. Returns the lens, the line of its top rim and the two hinge points.
 */
export function sunglasses(s: number): { lens: THREE.BufferGeometry; rim: THREE.Vector3[]; ends: [THREE.Vector3, THREE.Vector3] } {
  const SPAN = 1.22;
  const across = 56;
  const down = 12;
  const top = (phi: number) => 0.05 - 0.006 * phi * phi;
  const bottom = (phi: number) => {
    const a = Math.abs(phi);
    return -0.015 + 0.024 * Math.exp(-((phi / 0.13) ** 4)) + 0.004 * a + 0.03 * (a / SPAN) ** 6;
  };
  const at = (phi: number, v: number): THREE.Vector3 => {
    const yt = top(phi);
    const y = yt + (bottom(phi) - yt) * v;
    // Inset towards the face below the rim (lens tilt) and a little curve top to bottom.
    const inset = 0.07 * (yt - y) + 1.5 * (y - (yt + bottom(phi)) / 2) ** 2;
    const a = 0.08 - inset;
    const b = 0.077 - inset;
    return new THREE.Vector3(a * Math.sin(phi) * s, y * s, (-0.037 - b * Math.cos(phi)) * s);
  };
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  for (let i = 0; i <= across; i++) {
    const phi = -SPAN + (2 * SPAN * i) / across;
    for (let j = 0; j <= down; j++) {
      const p = at(phi, j / down);
      positions.push(p.x, p.y, p.z);
      uvs.push(i / across, j / down);
    }
  }
  for (let i = 0; i < across; i++)
    for (let j = 0; j < down; j++) {
      const a = i * (down + 1) + j;
      const b = a + down + 1;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  const lens = new THREE.BufferGeometry();
  lens.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  lens.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  lens.setIndex(indices);
  lens.computeVertexNormals();
  const rim: THREE.Vector3[] = [];
  for (let i = 0; i <= 24; i++) rim.push(at(-SPAN + (2 * SPAN * i) / 24, -0.04));
  return { lens, rim, ends: [at(-SPAN, 0.15), at(SPAN, 0.15)] };
}
