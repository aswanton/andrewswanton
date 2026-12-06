// Builds a rider's meshes off the main thread (about a second of work), so changing the rider
// never freezes the page.
import { BIND_INPUT, fitRider, solvePose, type Body } from "./rider-fit";
import { buildRider, type RiderMeshes } from "./rider-shape";

function buffers(m: RiderMeshes): Transferable[] {
  const list: ArrayBufferLike[] = [];
  for (const mesh of [m.body, m.head, ...m.hands, ...m.shoes]) list.push(mesh.positions.buffer, mesh.normals.buffer, mesh.indices.buffer, mesh.kit.buffer, mesh.pat.buffer, mesh.ao.buffer);
  list.push(m.body.skinIndex.buffer, m.body.skinWeight.buffer, m.helmet.positions.buffer, m.helmet.normals.buffer, m.helmet.indices.buffer, m.helmet.zone.buffer);
  return list as Transferable[];
}

self.onmessage = (event: MessageEvent<{ id: number; body: Body }>) => {
  const { id, body } = event.data;
  const fit = fitRider(body);
  const meshes = buildRider(fit, solvePose(fit, BIND_INPUT));
  (self as unknown as Worker).postMessage({ id, meshes }, buffers(meshes));
};
