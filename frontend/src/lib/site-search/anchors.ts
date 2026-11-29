// Parsing of pasted "preferred location" lists for the site search.

import { parseCoordsInput } from "@/components/tops-map/EndpointPicker";
import type { SiteAnchor } from "./types";

/** One location per line; any text around the coordinates becomes the label. */
export function parseAnchorLines(text: string): { anchors: Array<Omit<SiteAnchor, "id">>; invalid: number } {
    const anchors: Array<Omit<SiteAnchor, "id">> = [];
    let invalid = 0;
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        const direct = parseCoordsInput(line);
        if (direct) {
            anchors.push({ ...direct, label: "" });
            continue;
        }
        // "<label> <x> <z>" / "<x>, <z> <label>": parse the numeric pair alone.
        const m = line.match(/(-?\d+)\s*[,|\s]\s*(-?\d+)/);
        if (m) {
            const coords = parseCoordsInput(`${m[1]}, ${m[2]}`);
            if (coords) {
                const label = line.replace(m[0], "").replace(/[,:;|]+/g, " ").trim();
                anchors.push({ ...coords, label: label.slice(0, 60) });
                continue;
            }
        }
        invalid++;
    }
    return { anchors, invalid };
}
