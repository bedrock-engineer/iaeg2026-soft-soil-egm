// The bimpolars demo's layout and interactions, with the models read from R2 at runtime.
import { PDOK_3D_BUILDINGS, type Point, RD_NEW, Viewer } from "@bedrock-engineer/kijkdoos";
import type { Basemap, FootprintMap } from "./footprint-map";
import { type Footprints, selectedFootprints } from "./footprints";
import { loadR2Model, type SoilElement } from "./load-model";
import { splitter } from "./splitter";
import { classifySamples, readReadings, samplesOf } from "../cpt-samples.ts";
import { CPT_PARAMETERS, type CptParameter, mountCptPlot } from "../cpt-plot.ts";
import { mountCrossSections } from "../cross-sections.ts";
import { gammaMissing, SoilModel } from "../soil-model.ts";
import { viewerControls, zoneCheckboxes } from "../viewer-controls.ts";

/** The site in RD New and m NAP, and what to add to NAP there for heights above the ellipsoid (m) */
const SITE = { crs: RD_NEW, center: [122100, 488750, 0] as Point, geoidHeight: 42.96 };

/** Where the camera starts: west of the volumes, looking east along the pit at the building */
const START_VIEW = {
  position: [121555, 488794, 166] as Point,
  target: [122070, 488725, 0] as Point,
};

/** m, the samples' height: the cells' */
const SAMPLE_HEIGHT = 0.25;

/** The soil's property sets, which a selected CPT layer or volume shows */
const PROPERTY_SETS = ["CPT", "SBTn volume"];

/** Their statistics' names on the card */
const STATISTICS: Record<string, string> = {
  layer: "Layer",
  qc: "qc (MPa)",
  fs: "fs (MPa)",
  rf: "Rf (%)",
  ic: "Ic",
  ic_spread: "Ic P90 − P10",
  qtn: "Qtn",
  fr: "Fr (%)",
  sbtn_probability: "Probability of the zone",
  domain: "Simulation domain",
  stratigraphic_unit: "Stratigraphic unit",
  grondsoort: "GeoTOP soil type",
  top_z: "Top (m NAP)",
  bottom_z: "Bottom (m NAP)",
  thickness: "Thickness (m)",
  samples: "Samples",
  readings: "Readings",
  cells: "Cells",
  volume_m3: "Volume (m³)",
  parts: "Parts",
  model_share: "Share of the model",
};

/** Shown in the card's title already */
const IN_THE_NAME = new Set(["bro_id", "sbtn", "sbtn_zone", "x", "y"]);

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}


function paragraph(className: string, text: string): HTMLParagraphElement {
  const p = document.createElement("p");
  p.className = className;
  p.textContent = text;
  return p;
}

function level(elevation: number | null): string {
  return elevation === null ? "" : ` · level ${elevation >= 0 ? "+" : ""}${elevation.toFixed(2)} m`;
}

function format(value: unknown): string {
  if (typeof value !== "number") {
    return String(value ?? "–");
  }
  return Number.isInteger(value) ? value.toLocaleString("en") : Number(value.toPrecision(3)).toString();
}

/**
 * A property set's statistics as rows: a median with its minimum and maximum in one, a dominant
 * category with its share
 */
function statistics(set: Record<string, unknown>): HTMLDListElement {
  const list = document.createElement("dl");
  list.className = "statistics";
  for (const [key, value] of Object.entries(set)) {
    let [name, text] = [key, format(value)];
    if (key.endsWith("_median")) {
      name = key.slice(0, -"_median".length);
      text = `${format(value)} (${format(set[`${name}_min`])} – ${format(set[`${name}_max`])})`;
    } else if (key.endsWith("_dominant")) {
      name = key.slice(0, -"_dominant".length);
      text = `${format(value)} (${Math.round(Number(set[`${key}_share`]) * 100)}%)`;
    } else if (key === "model_share") {
      text = `${(Number(value) * 100).toFixed(1)}%`;
    } else if (IN_THE_NAME.has(key) || /_(min|max|share)$/.test(key)) {
      continue;
    }
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = STATISTICS[name] ?? name.replaceAll("_", " ");
    description.textContent = text;
    list.append(term, description);
  }
  return list;
}

/**
 * The card: what is selected, nothing without a selection (the header says how). A CPT layer or volume
 * shows its property set's statistics.
 */
function describe(
  card: HTMLElement,
  ids: string[],
  footprints: Footprints,
  soil: Map<string, SoilElement>,
) {
  const { features, storeys } = selectedFootprints(footprints, ids);
  const lines: HTMLElement[] = [];
  const element = soil.get(ids[0]);
  const set = PROPERTY_SETS.find((name) => element?.properties[name]);
  if (ids.length === 1 && element && set) {
    lines.push(paragraph("class", set === "CPT" ? "Interpreted CPT layer" : "SBTn volume"));
    lines.push(paragraph("name", element.name));
    lines.push(statistics(element.properties[set]));
    card.replaceChildren(...lines);
    return;
  }
  if (ids.length === 1 && features.length === 1) {
    const { properties } = features[0];
    lines.push(paragraph("class", properties.class ?? "element"));
    lines.push(paragraph("name", properties.name ?? properties.id));
    if (properties.storey) {
      lines.push(paragraph("storey", properties.storey + level(properties.elevation)));
    }
  } else if (ids.length > 1) {
    const on = storeys.length === 1 ? "storey" : "storeys";
    lines.push(paragraph("name", `${ids.length} elements on ${storeys.length} ${on}`));
    const list = document.createElement("ul");
    for (const { properties } of features) {
      const item = document.createElement("li");
      item.textContent = `${properties.class}: ${properties.name ?? properties.id}`;
      list.appendChild(item);
    }
    lines.push(list);
  }
  if (features.length < ids.length) {
    const without = ids.length - features.length;
    lines.push(
      paragraph("hint", `${without === 1 ? "One element has" : `${without} have`} no footprint.`),
    );
  }
  card.replaceChildren(...lines);
}

/** The cross sections, then the CPT plot under them once the probabilities and qc are there */
async function soilSections(ring: Promise<number[][]>) {
  const sectionsPane = byId("cross-sections");
  const plotPane = byId("cpt-plot");
  try {
    const soil = new SoilModel();
    const [grid, readings, gamma, footprint] = await Promise.all([
      soil.grid(),
      readReadings(),
      gammaMissing(),
      ring,
    ]);
    const all = samplesOf(readings, SAMPLE_HEIGHT);
    const { usable } = classifySamples(all, grid, SAMPLE_HEIGHT, gamma);
    sectionsPane.replaceChildren();
    // The CPT plot shows qc, fs or Ic as the sections last did: they set its radio, it never sets theirs
    const isCptParameter = (parameter: string): parameter is CptParameter =>
      (CPT_PARAMETERS as readonly string[]).includes(parameter);
    let follow: CptParameter = "qc";
    let plot: ReturnType<typeof mountCptPlot> | null = null;
    const sections = mountCrossSections(sectionsPane, soil, grid, all, footprint, (parameter) => {
      if (isCptParameter(parameter)) {
        follow = parameter;
        plot?.show(parameter);
      }
    });
    // What the sections report, for the headless test
    const report = () => {
      sectionsPane.dataset.selectedCpt = sections.get("selected_cpt") ?? "";
    };
    sections.on("change:selected_cpt", report);
    report();

    const percentiles = async (parameter: CptParameter) => {
      const [p10, p50, p90] = await Promise.all(
        ([10, 50, 90] as const).map((p) => soil.values(`${parameter}_p${p}`)),
      );
      return { p10, p50, p90 };
    };
    const [probability] = await Promise.all([soil.probability(), percentiles(follow)]);
    const cpts = new Map(sections.get("cpts").map((cpt) => [cpt.bro_id, cpt]));
    // A click on a CPT in the plan draws it; moving the sections does not
    plot = mountCptPlot(
      plotPane,
      { grid, probability, percentiles, samples: usable },
      () => cpts.get(sections.get("selected_cpt") ?? "") ?? null,
      follow,
    );
    sections.on("change:selected_cpt", plot.draw);
  } catch (error) {
    console.error("The soil model failed to load", error);
    sectionsPane.textContent = `The soil model failed to load: ${error}`;
  }
}

async function main() {
  const viewerPane = byId("viewer-pane");
  const mapPane = byId("map-pane");
  const loading = byId("loading");
  const card = byId("selection");
  const form = byId<HTMLFormElement>("layers");
  zoneCheckboxes(byId("sbtn-zones"));
  // The viewer and the map follow their panes' sizes themselves
  splitter(byId("splitter"), viewerPane.parentElement as HTMLElement);

  // Side by side only: stacked, on a phone, there is no map, and MapLibre never loads
  const sideBySide = matchMedia("(min-width: 901px)");
  const placeCard = () => (sideBySide.matches ? mapPane : viewerPane).append(card);
  sideBySide.addEventListener("change", placeCard);
  placeCard();

  const { home, site, models: loadingModels } = loadR2Model();
  void soilSections(site.then(({ ring }) => ring));

  // The map opens as soon as the model file's metadata gives the building's bounds, so that it moves
  // while the models load (joost); the outline and the footprints follow
  let ids: string[] = [];
  let footprints: Footprints | null = null;
  let opening: Promise<FootprintMap> | null = null;
  const openMap = () => {
    if (opening || !sideBySide.matches) {
      return;
    }
    opening = (async () => {
      const [{ FootprintMap }, { addBroLocations }, bounds] = await Promise.all([
        import("./footprint-map"),
        import("./bro-locations"),
        home,
      ]);
      const map = new FootprintMap(byId("map"), bounds);
      addBroLocations(map.map);
      void site.then(({ outline }) => map.setOutline(outline));
      for (const button of document.querySelectorAll<HTMLButtonElement>(".basemaps button")) {
        button.addEventListener("click", () => {
          map.setBasemap(button.dataset.basemap as Basemap);
          for (const other of document.querySelectorAll(".basemaps button")) {
            other.setAttribute("aria-pressed", String(other === button));
          }
        });
      }
      if (footprints) {
        map.setFootprints(footprints);
      }
      if (ids.length) {
        map.select(ids);
      }
      return map;
    })();
  };
  sideBySide.addEventListener("change", openMap);
  openMap();
  /** Runs use on the map once it is open, if it opens */
  const onMap = (use: (map: FootprintMap) => void) => void opening?.then(use);

  const attempt = (what: string, promise: Promise<void>) =>
    void promise.catch((error: unknown) => {
      console.error(`${what} failed to load`, error);
      byId("viewer-problems").append(paragraph("", `${what} failed to load.`));
    });

  try {
    const viewer = await Viewer.create(byId<HTMLDivElement>("viewer"), SITE);
    viewer.on("credits", (credits) => {
      byId("viewer-credits").textContent = credits.join(" · ");
    });
    viewer.groundOpacity = 0;
    viewer.lookFrom(START_VIEW.position, START_VIEW.target);
    const { models, groups, footprints: all, soil } = await loadingModels;
    footprints = all;
    onMap((map) => map.setFootprints(all));
    models.forEach((model) => viewer.addModel(model));

    viewer.on("select", (selected) => {
      ids = selected;
      card.dataset.ids = JSON.stringify(ids);
      card.dataset.drawn = "[]";
      describe(card, ids, all, soil);
      onMap((map) => {
        map.select(ids);
        // What the map draws once it is still, for a headless test
        map.map.once("idle", () => {
          card.dataset.drawn = JSON.stringify(map.drawnSelection());
        });
      });
    });

    viewerControls(form, viewer, groups, attempt);
    const { ring } = await site;
    // Without the buildings that stand where the building of the model comes
    const buildings = viewer.addTiles(PDOK_3D_BUILDINGS, [ring as Array<[number, number]>]);
    attempt(
      "The 3D buildings",
      buildings.then(() => viewer.showTiles(PDOK_3D_BUILDINGS, form.buildings.checked)),
    );
    loading.hidden = true;
  } catch (error) {
    console.error("The page failed to load", error);
    loading.replaceChildren(
      paragraph("", `The model failed to load: ${error}`),
    );
  }
}

void main();
