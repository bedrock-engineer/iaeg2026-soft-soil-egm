// The GeoBIM notebook's checkboxes beside its viewer, under the page's: the context, the models and the
// SBTn volumes one by one. The models stay loaded, so that the camera stays where it is.
import { MAPTERHORN, PDOK_3D_BUILDINGS, PDOK_MAP, type Viewer } from "@bedrock-engineer/kijkdoos";
import { KEPT_ZONES, zoneColor, zoneLabel } from "./soil-model.ts";

/** How solid the map is: the soil stays in sight through it */
const MAP_OPACITY = 0.5;

/** The ids of the elements behind each checkbox */
export interface Groups {
  architecture: string[];
  structure: string[];
  cpts: string[];
  /** Per zone */
  volumes: Map<number, string[]>;
}

/** A checkbox per kept zone with its swatch, in the SBTn group */
export function zoneCheckboxes(group: HTMLElement) {
  for (const zone of KEPT_ZONES) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    const swatch = document.createElement("span");
    input.type = "checkbox";
    input.name = `zone-${zone}`;
    input.checked = true;
    input.disabled = true;
    swatch.className = "swatch";
    swatch.style.background = zoneColor(zone);
    label.append(input, swatch, zoneLabel(zone));
    group.append(label);
  }
}

/** @param attempt Tells in the viewer when what it loads fails */
export function viewerControls(
  form: HTMLFormElement,
  viewer: Viewer,
  groups: Groups,
  attempt: (what: string, loading: Promise<void>) => void,
) {
  const checked = (name: string) => (form.elements.namedItem(name) as HTMLInputElement).checked;

  function showElements() {
    const hidden = new Set([
      ...(checked("architecture") ? [] : groups.architecture),
      ...(checked("structure") ? [] : groups.structure),
      ...(checked("cpts") ? [] : groups.cpts),
      ...KEPT_ZONES.flatMap((zone) =>
        checked("volumes") && checked(`zone-${zone}`) ? [] : (groups.volumes.get(zone) ?? []),
      ),
    ]);
    viewer.filter((id) => !hidden.has(id));
  }

  // The map and its terrain load when they are first shown
  let hasMap = false;
  function showMap() {
    viewer.groundOpacity = checked("map") ? MAP_OPACITY : 0;
    if (checked("map") && !hasMap) {
      hasMap = true;
      attempt("The map", viewer.setMap(PDOK_MAP));
      attempt("The terrain", viewer.setTerrain(MAPTERHORN));
    }
  }

  const showBuildings = () => viewer.showTiles(PDOK_3D_BUILDINGS, checked("buildings"));

  form.addEventListener("change", (event) => {
    const name = (event.target as HTMLInputElement).name;
    if (name === "map") {
      showMap();
    } else if (name === "buildings") {
      showBuildings();
    } else {
      showElements();
    }
  });
  for (const input of form.querySelectorAll("input")) {
    input.disabled = false;
  }
  showMap();
  showElements();
}
