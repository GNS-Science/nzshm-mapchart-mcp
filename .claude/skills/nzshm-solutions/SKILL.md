---
name: nzshm-solutions
description: Analyse OpenSHA / NZSHM rupture set and inversion solution zip files (fault sections, rupture rates, participation rates, MFDs, slip rates) and map the results. Use when the user mentions a solution.zip, rupture set, inversion solution, composite solution, fault section rates, or wants fault/rupture data plotted.
---

# Analysing OpenSHA solution files

## Terminology

If nzshm-opensha is checked out, read its `UBIQUITOUS_LANGUAGE.md` (a short glossary) to interpret the user's request. It defines the NZSHM terms: rupture set, rupture, fault section, sub section, solution, partition, crustal and subduction, joint and exclusive ruptures, incremental and cumulative MFDs, rate, and crustal area fraction. Its "aliases to avoid" column maps loose words to these terms. For example, "event" means a rupture, "domain" or "region" means a partition, "multi-partition rupture" means a joint rupture, and "frequency" means rate. Use the glossary terms in your answers. Ask the user when a request is still ambiguous.

In the zip, each `fault_sections.geojson` feature is a sub section (`FaultName` ends in ", Subsection N"), and `ParentName` is the fault it belongs to. A joint rupture is one whose sections have more than one `Partition`.

## File format

A solution is a zip ("Modular Fault System Solution"). Spec: https://opensha.org/Modular-Fault-System-Solution. Each zip has a `README` and `modules.json` files listing what's inside. Peek with `unzip -l` and `unzip -p <zip> <file> | head`.

`ruptures/` (the rupture set):
- `fault_sections.geojson`: one feature per subsection. `FaultID` = section index, `FaultName`, `ParentID`/`ParentName`, `SlipRate` (mm/yr), `DipDeg`, `Rake`, `UpDepth`/`LowDepth` (km), `Partition` (CRUSTAL, HIKURANGI, PUYSEGUR…), `TectonicRegion`. Geometry is the trace (LineString).
- `indices.csv`: `Rupture Index, Num Sections, # 1, # 2, …` = the section indices in each rupture. Large (around 100 MB); stream it, don't load it all.
- `properties.csv`: `Rupture Index, Magnitude, Average Rake (degrees), Area (m^2), Length (m)`
- `sect_slip_rates.csv`: target slip rate per section in **m/yr**.
- `average_slips.csv`: average slip per rupture (m).
- Others: `tectonic_regimes.csv`, `*_inversion_target_mfds.json`, `rupture_sub_set_mappings.json`, `cluster_ruptures.json`, `build_info.json`.

`solution/`:
- `rates.csv`: `Rupture Index, Annual Rate`. This is the inversion result.
- Others: `NZSHM_config.jsonc` (inversion config), `annealing_progress.csv`, `inversion_misfit_progress.csv`, and sometimes `hazard_map_curves/`.

Composite solutions, such as `NSHM_v1.0.4_CompositeSolution.zip`, have a different layout. Use solvis for those.

## Common derived quantities

- **Participation rate** of a section: sum of the rates of ruptures that contain it. 1/rate is the recurrence interval.
- **Solution slip rate** of a section: sum of rate × average slip over the ruptures that contain it. Compare it with `sect_slip_rates.csv`.
- **Section MFD**: bin the magnitudes of the ruptures that contain it, weighted by rate.
- **Nucleation rate**: each rupture's rate × that section's share of the rupture's area.
- **Co-rupturing faults**: rate-weighted count of the other parent faults in the section's ruptures.

## Writing scripts

- Use plain Python 3 (stdlib `zipfile`, `csv`, `json`) and read files straight from the zip. Put scripts and outputs in the scratchpad, and make the zip path and parameters into arguments so the script can be reused.
- Filter early: for example, find the relevant sections first, then stream `indices.csv` once.
- For distances from a point, a local equirectangular projection plus point-to-segment distance is good enough.
- Watch units (m vs mm, m vs km) and print a short summary table.

## Existing outputs

A run directory often already has generated reports next to `solution.zip` (for example `report*/` folders with markdown and PNG plots). Check them before recomputing anything.

## Related repos (if checked out)

They're usually siblings under one code folder (`opensha` must be next to `nzshm-opensha`). Search with something like `ls ~/code` or `find ~ -maxdepth 3 -name solvis -type d`, and ask the user if you can't find them. Read their code to see how a quantity is defined before writing your own version.

**solvis** (https://github.com/GNS-Science/solvis) is a Python library for analysing these files.
- Start with `CLAUDE.md` (architecture) and `docs/usage.md` (worked examples).
- Look in `solvis/solution/` for loading single, multi-branch and composite solutions as pandas DataFrames, and for participation calculations and fault surface geometry. Look in `solvis/filter/` for chainable rupture filters by parent fault, section, magnitude and rate. `demo/` has example analyses, including city- and polygon-based ones.
- It needs Python 3.10+ and Poetry (`poetry sync`), plus `nzshm-model` for composite solutions. Prefer it over hand-rolled code for composite solutions or polygon queries; for quick single-solution stats, plain stdlib is fine. `test/fixtures/` has small solution zips for testing.

**opensha** (https://github.com/opensha/opensha) is the reference implementation. Look under `src/main/java/org/opensha/sha/earthquake/faultSysSolution/`:
- `modules/`: roughly one class per optional zip file. This is where to find what a file means and its units (slip rates, average slips, MFDs, tectonic regimes and so on).
- `reports/plots/`: one class per report section, and each is a recipe for a derived quantity (participation, nucleation, MFDs, slip rates, section-by-section detail, paleo comparison, segmentation). `ReportPageGen` builds a full markdown/PNG report from a solution zip (`-i <zip> -od <outdir>`; it has a comparison option and can skip slow sections).
- `util/`: averaging and merging solutions, and hazard map and site hazard calculations.

**nzshm-opensha** (https://github.com/GNS-Science/nzshm-opensha) has the NZ-specific inversion, joint (crustal + subduction) ruptures, and reports.
- Start with `claude.md` (package map) and `doc/` (write-up, fault sections, joint inversion and ruptures, inversion cookbook).
- NZ report generation is `NZSHM22_ReportPageGen` in `nz/cri/gns/NZSHM22/util/`. Joint-solution plots (joint rupture rates, partition summary, participation-change maps) are in `opensha/inversion/joint/reporting/`, and GeoJSON helpers are in `opensha/util/`.
- To run Java tools without building, look for a prebuilt jar in `build/libs/` (`nzshm-opensha-all.jar`) and run `java -cp <jar> <class> ...`. Otherwise build with `./gradlew fatJar` (JDK 11+).

## Mapping results (nzshm-map MCP)

If the `nzshm-map` MCP tools (`map_show_layer`, `map_set_view`, `map_get_state`, `map_select`, `screenshot`, `map_remove_layer`) are available, use them to draw results:

- Write a GeoJSON FeatureCollection: section traces with computed properties such as `participation_rate`, `recurrence_yrs` and `slip_rate_mm_yr`. Pass it with `path` when it's over about 1 MB.
- Rates span orders of magnitude, so use `style.colorBy` with `scale: "log"`, and set `min`/`max` so near-zero rates don't stretch the colour scale. Set `tooltipFields` and `legendTitle`.
- Always give `description` (on `map_show_layer` and `chart_show`): how the data was made in one line, with the solution path and any filters or cut-offs, e.g. "MFD of the joint solution C:/…/solution.zip, by partition". Notes snapshots are described with it.
- When the user says "selected", "this fault" or "what I drew", call `map_get_state` first (`map_select` with `within` picks the features inside an area). Selected features carry their properties, such as `section_id`.
- Take a `screenshot` only to check how a layer looks. Remove layers you replace so the map doesn't fill up with stale ones.

## Linked windows (`link_create`)

For requests like "create an MFD plot for the ruptures that intersect the selection in the current map" or "draw a map of the ruptures in the selected magnitude ranges of the current plot", make a link so the target redraws whenever the user changes the selection:

1. Draw the source first if needed, and check its state with `map_get_state` / `chart_get_state` (which window is "current", field names such as `FaultID`).
2. Write a script in the scratchpad that reads the source state from stdin and prints the target's new arguments as one JSON object (see the server's link instructions). Write big results to a file and print `{"path": ...}`.
3. Each change starts a new process: cache what's slow to load (rupture → sections, magnitudes, rates) in a pickle next to the script on the first run.
4. Handle an empty selection (all ruptures, or none), and print to stderr, never stdout, for logging.
5. Test it: `echo '<state json>' | python link_mfd.py`, then `link_create`. Check `link_list` for errors after the user tries it.

Sketch (map selection of sections → MFD chart; the chart was first drawn with `chart_show` from the same CSV columns):

```python
import csv, json, math, os, pickle, sys, tempfile, zipfile
ZIP = r"C:\...\solution.zip"
CACHE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "link_mfd.pkl")

def load():
    if os.path.exists(CACHE):
        return pickle.load(open(CACHE, "rb"))
    with zipfile.ZipFile(ZIP) as z:
        rate = {int(r[0]): float(r[1]) for r in list(csv.reader(z.open("solution/rates.csv").read().decode().splitlines()))[1:]}
        mag = {int(r[0]): float(r[1]) for r in list(csv.reader(z.open("ruptures/properties.csv").read().decode().splitlines()))[1:]}
        sects = {}
        with z.open("ruptures/indices.csv") as f:
            for i, row in enumerate(csv.reader(line.decode() for line in f)):
                if i and rate.get(int(row[0]), 0) > 0:
                    sects[int(row[0])] = {int(s) for s in row[2:]}
    data = (rate, mag, sects)
    pickle.dump(data, open(CACHE, "wb"))
    return data

state = json.load(sys.stdin)
rate, mag, sects = load()
chosen = {f["properties"]["FaultID"] for f in state["selected"]}
bins = {}
for r, s in sects.items():
    if not chosen or s & chosen:
        m = math.floor(mag[r] * 10) / 10
        bins[m] = bins.get(m, 0) + rate[r]
out = os.path.join(tempfile.gettempdir(), "link_mfd.csv")
with open(out, "w", newline="") as f:
    w = csv.writer(f); w.writerow(["magnitude", "rate"]); w.writerows(sorted(bins.items()))
print(json.dumps({"path": out, "title": f"MFD: {len(chosen) or 'all'} sections"}))
```

For drawn shapes, use `state["inDrawn"][layerId]["features"]`: the features of each map layer that intersect the drawn shapes, with their properties (e.g. `FaultID`), so no geometry test is needed. It is `{}` when nothing is drawn. For a chart source, `state["selected"]` holds the selected source rows (e.g. `{"magnitude": 7.2, "rate": ...}`); print `{"path": "<ruptures.geojson>"}` for a map layer target.
