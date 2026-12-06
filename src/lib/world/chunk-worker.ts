// Builds terrain chunks off the main thread so walking never stutters.
import { createGenerator, type ChunkRequest } from "./generate";
import { createTerrain } from "./terrain";
import type { RouteData } from "../ride/route";

type Job =
  | { type: "init"; seed: number; road?: RouteData | null }
  | ({ type: "chunk"; id: number } & ChunkRequest)
  | { type: "cover"; id: number; x0: number; z0: number; size: number; density: number }
  | { type: "map"; id: number; x: number; z: number; res: number; scale: number };

let generator: ReturnType<typeof createGenerator> | null = null;

self.onmessage = (event: MessageEvent<Job>) => {
  const job = event.data;
  if (job.type === "init") {
    generator = createGenerator(createTerrain(job.seed, job.road));
    return;
  }
  if (!generator) return;
  if (job.type === "chunk") {
    const result = generator.buildChunk(job);
    const transfer: Transferable[] = [result.positions.buffer, result.normals.buffer, result.colors.buffer];
    if (result.water) transfer.push(result.water.positions.buffer, result.water.depth.buffer, result.water.flow.buffer, result.water.indices.buffer);
    for (const list of result.plants) if (list) transfer.push(list.buffer);
    (self as unknown as Worker).postMessage({ type: "chunk", id: job.id, result }, transfer);
  } else if (job.type === "cover") {
    const lists = generator.buildGroundCover(job.x0, job.z0, job.size, job.density);
    (self as unknown as Worker).postMessage({ type: "cover", id: job.id, lists }, lists.map((list) => list.buffer));
  } else if (job.type === "map") {
    const data = generator.buildMap(job.x, job.z, job.res, job.scale);
    (self as unknown as Worker).postMessage({ type: "map", id: job.id, data }, [data.buffer]);
  }
};
