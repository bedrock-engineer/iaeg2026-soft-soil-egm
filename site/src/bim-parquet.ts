// Reads BIM DataFrames from the Parquet files that bimpolars writes, and turns their meshes into the
// parts that kijkdoos draws.
import type { Part } from "@bedrock-engineer/kijkdoos";
import {
  type AsyncBuffer,
  asyncBufferFromUrl,
  type FileMetaData,
  parquetMetadataAsync,
  parquetReadObjects,
} from "hyparquet";
import { compressors } from "hyparquet-compressors";
import { type SiteCrs, siteCrs } from "./site-crs.ts";

/** As bimpolars 0.2 writes it, like a glTF node: each mesh has its own coordinates */
interface GltfMesh {
  /** From the mesh's coordinates to the CRS, column by column */
  matrix: number[];
  primitives: Array<{
    positions: number[][];
    indices: number[];
    /** Linear RGBA */
    material: { base_color: number[] };
  }>;
}

/** As it was before bimpolars 0.2: coordinates in the CRS, and sRGB colors */
interface OlderMesh {
  vertices: number[];
  faces: number[];
  styles: Array<{ rgba: number[]; face_count: number }>;
}

export type Mesh = GltfMesh | OlderMesh;

export interface Parquet {
  file: AsyncBuffer;
  metadata: FileMetaData;
}

/** A Parquet file and its metadata, read once for all the reads of its columns */
export async function openParquet(url: string): Promise<Parquet> {
  const file = await asyncBufferFromUrl({ url });
  return { file, metadata: await parquetMetadataAsync(file) };
}

export async function readRows<Row>({ file, metadata }: Parquet, columns: string[]): Promise<Row[]> {
  return (await parquetReadObjects({ file, metadata, columns, compressors, utf8: false })) as Row[];
}

function jsonMetadata({ metadata }: Parquet, name: string) {
  const text = metadata.key_value_metadata?.find(({ key }) => key === name)?.value;
  return text ? JSON.parse(text) : undefined;
}

/** The bounds of a GeoParquet column, [west, south, east, north], from the file's metadata alone */
export function geoBounds(parquet: Parquet, column: string): [number, number, number, number] {
  const bbox = jsonMetadata(parquet, "geo")?.columns?.[column]?.bbox;
  if (!bbox) {
    throw new Error(`The Parquet file has no GeoParquet bbox for ${column}`);
  }
  return bbox;
}

/** The CRS of the meshes: in the file's metadata, or before bimpolars 0.2 in the bim_crs column */
export async function meshCrs(parquet: Parquet): Promise<SiteCrs> {
  const crs = jsonMetadata(parquet, "bimpolars")?.columns?.mesh?.crs;
  if (crs) {
    return siteCrs(crs);
  }
  const rows = await readRows<{ bim_crs: string | null }>(parquet, ["bim_crs"]);
  return siteCrs(rows.find((row) => row.bim_crs)!.bim_crs!);
}

/** A mesh as parts for kijkdoos, one per color, in the CRS of the file */
export function partsOf(id: string, mesh: Mesh): Part[] {
  if ("primitives" in mesh) {
    return mesh.primitives.map(({ positions, indices, material }) => ({
      id,
      positions: positions.flat(),
      indices,
      color: hex(material.base_color.slice(0, 3).map(toSrgb)),
      matrix: mesh.matrix,
    }));
  }
  let start = 0;
  return mesh.styles.map(({ rgba, face_count }) => {
    const indices = mesh.faces.slice(start, (start += 3 * face_count));
    return { id, positions: mesh.vertices, indices, color: hex(rgba) };
  });
}

const toSrgb = (linear: number) =>
  linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;

const hex = ([r, g, b]: number[]) =>
  [r, g, b].reduce((color, channel) => color * 256 + Math.round(channel * 255), 0);
