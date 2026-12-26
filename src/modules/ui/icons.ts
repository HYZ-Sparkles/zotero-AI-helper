const SVG_NS = "http://www.w3.org/2000/svg";

const PATHS = {
  plus: ["M12 5v14", "M5 12h14"],
  "arrow-up": ["M12 19V5", "m5 12 7-7 7 7"],
  square: ["M7 7h10v10H7z"],
  "chevron-down": ["m6 9 6 6 6-6"],
  pencil: [
    "M12 20h9",
    "M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z",
  ],
  "trash-2": [
    "M3 6h18",
    "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6",
    "M10 11v6",
    "M14 11v6",
    "M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2",
  ],
  "alert-circle": [
    "M12 8v5",
    "M12 16.5v.5",
    "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z",
  ],
  x: ["M18 6 6 18", "m6 6 12 12"],
  image: [
    "M4 5h16v14H4z",
    "M4 15l4.5-4.5 4 4",
    "M13 13.5l2.5-2.5 4.5 4.5",
    "M9.5 9.5v.5",
  ],
  star: [
    "M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z",
  ],
  play: ["M6 4l14 8-14 8V4z"],
  loader: ["M21 12a9 9 0 1 1-6.219-8.56"],
} as const;

export type IconName = keyof typeof PATHS;

export interface IconOptions {
  size?: number;
  filled?: boolean;
}

export function createIcon(
  doc: Document,
  name: IconName,
  options: IconOptions = {},
): Element {
  const size = String(options.size ?? 16);
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("fill", options.filled ? "currentColor" : "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of PATHS[name]) {
    const path = doc.createElementNS(SVG_NS, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}
