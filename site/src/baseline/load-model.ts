// Reads the building and the soil's BIM DataFrames from R2, for the 3D view and the footprint map.
import type { ModelData } from "@bedrock-engineer/kijkdoos";
import { geoBounds, type Mesh, meshCrs, openParquet, type Parquet, partsOf, readRows } from "../bim-parquet.ts";
import { buildingFootprint, modelParquetUrl } from "../project-geometry.ts";
import { isKept, SOIL_MODEL_URL } from "../soil-model.ts";
import type { Groups } from "../viewer-controls.ts";
import type { Footprints } from "./footprints";

type Geometry = GeoJSON.Polygon | GeoJSON.MultiPolygon;

/** A CPT layer or volume, with its property set: {"CPT": {...}} or {"SBTn volume": {...}} */
export interface SoilElement {
  id: string;
  name: string;
  class: string;
  properties: Record<string, Record<string, unknown>>;
  mesh: Mesh;
  geog: Geometry | null;
}

/** The building's light columns, which are in and decoded long before the meshes */
interface BuildingElement {
  id: string;
  name: string;
  class: string;
  container: string | null;
  elevation: number | null;
  geog: Geometry | null;
}

/** The soil's BIM DataFrames beside the building, and their property sets' names */
const SOIL = {
  cpts: { url: `${SOIL_MODEL_URL}cpts_interpreted_25cm.parquet`, propertySet: "CPT" },
  volumes: { url: `${SOIL_MODEL_URL}sbtn_volumes_25cm.parquet`, propertySet: "SBTn volume" },
};

/** Parquet's int64 arrives as BigInt, which JSON has no place for: plain numbers */
function plain(value: unknown): unknown {
  if (typeof value === "bigint") return Number(value);
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === "object" && !ArrayBuffer.isView(value))
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  return value;
}

/** Elements as a model in RD New and m NAP */
async function modelOf(parquet: Parquet, rows: Array<{ id: string; mesh: Mesh | null }>): Promise<ModelData> {
  const { matrix } = await meshCrs(parquet);
  return { parts: rows.flatMap(({ id, mesh }) => (mesh ? partsOf(id, mesh) : [])), matrix };
}

/** The interpreted CPTs or the SBTn volumes, of the kept zones */
async function readSoil({ url, propertySet }: (typeof SOIL)[keyof typeof SOIL]) {
  const parquet = await openParquet(url);
  const columns = ["id", "name", "class", "properties", "mesh", "geog"];
  const elements = (await readRows<SoilElement>(parquet, columns))
    .map((row) => ({ ...row, properties: plain(row.properties) as SoilElement["properties"] }))
    .filter((row) => isKept(Number(row.properties[propertySet].sbtn_zone)));
  return { elements, model: await modelOf(parquet, elements) };
}

/**
 * What the page needs as it comes in: the building's bounds from the file's metadata (`home`, where
 * the map opens), its outline once the model's light columns are in (`site`, all the cross sections
 * need from the model), and the models once their meshes are decoded (`models`).
 */
export function loadR2Model() {
  const parquet = openParquet(modelParquetUrl);
  const home = parquet.then((opened) => geoBounds(opened, "geog"));
  // The two reads fetch only their own columns
  const reading = parquet.then((opened) =>
    readRows<BuildingElement>(opened, ["id", "name", "class", "container", "elevation", "geog"]),
  );
  const meshes = parquet.then((opened) =>
    readRows<{ mesh: Mesh | null; model_name: string }>(opened, ["mesh", "model_name"]),
  );
  const site = reading.then((rows) => {
    const { outline, ring } = buildingFootprint(
      rows.filter((r) => r.geog).map((r) => r.geog!),
    );
    return {
      outline: { type: "FeatureCollection", features: [outline] } as GeoJSON.FeatureCollection,
      /** The building's outline as a ring in RD New, for the cross sections */
      ring,
    };
  });
  return { home, site, models: readModels(parquet, reading, meshes) };
}

async function readModels(
  parquet: Promise<Parquet>,
  reading: Promise<BuildingElement[]>,
  meshes: Promise<Array<{ mesh: Mesh | null; model_name: string }>>,
) {
  const [opened, light, heavy, cpts, volumes] = await Promise.all([
    parquet,
    reading,
    meshes,
    readSoil(SOIL.cpts),
    readSoil(SOIL.volumes),
  ]);
  // Row by row, as both reads go through the file in order
  const building = light.map((row, i) => ({ ...row, ...heavy[i] }));
  const soil = [...cpts.elements, ...volumes.elements];
  const { unit } = await meshCrs(opened);
  const levels = new Map(building.filter((r) => r.class === "Levels").map((r) => [r.id, r]));
  const footprints: Footprints = {
    type: "FeatureCollection",
    features: [...building, ...soil.map((r) => ({ ...r, container: null }))]
      .filter((r) => r.mesh && r.geog)
      .map((r) => {
        const level = levels.get(r.container ?? "");
        return {
          type: "Feature",
          properties: {
            id: r.id,
            class: r.class,
            name: r.name,
            storey: level?.name ?? null,
            elevation: level?.elevation == null ? null : level.elevation * unit,
          },
          geometry: flat(r.geog!),
        };
      }),
  };
  const idsOf = (rows: Array<{ id: string }>) => rows.map(({ id }) => id);
  const groups: Groups = {
    architecture: idsOf(building.filter((r) => r.model_name.endsWith("-arch"))),
    structure: idsOf(building.filter((r) => r.model_name.endsWith("-str"))),
    cpts: idsOf(cpts.elements),
    volumes: new Map(
      volumes.elements.map((r) => [Number(r.properties[SOIL.volumes.propertySet].sbtn_zone), [r.id]]),
    ),
  };
  return {
    models: [await modelOf(opened, building), cpts.model, volumes.model],
    groups,
    footprints,
    soil: new Map(soil.map((element) => [element.id, element])),
  };
}

/** A geometry without its heights */
function flat(geometry: Geometry): Geometry {
  const flatten = (polygon: number[][][]) => polygon.map((ring) => ring.map((p) => p.slice(0, 2)));
  return geometry.type === "Polygon"
    ? { ...geometry, coordinates: flatten(geometry.coordinates) }
    : { ...geometry, coordinates: geometry.coordinates.map(flatten) };
}
