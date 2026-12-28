// Route declarations for the EvoBioRadar V6.0 research intelligence, trends, calibration, focal labs & interactive management module.
import { defineModule } from "@aihot/contracts/modules";

export const evobioModule = defineModule({
  name: "evobio",
  pages: [
    { path: "trends", file: "web/trends.tsx", id: "evobio-trends" },
    { path: "labs", file: "web/labs.tsx", id: "evobio-labs" },
    { path: "my-research", file: "web/my-research.tsx", id: "evobio-my-research" },
    { path: "clips", file: "web/clips.tsx", id: "evobio-clips" },
    { path: "software", file: "web/software.tsx", id: "evobio-software" },
    { path: "datasets", file: "web/datasets.tsx", id: "evobio-datasets" },
    { path: "versions", file: "web/versions.tsx", id: "evobio-versions" },
    { path: "calibration", file: "web/calibration.tsx", id: "evobio-calibration" },
    { path: "console", file: "web/console.tsx", id: "evobio-console" },
    { path: "archive", file: "web/archive.tsx", id: "evobio-archive" },
  ],
  apiPaths: [
    /^\/api\/v1\/(?:trends|labs|my-research|workspace|clips|software|datasets|literature\/versions|feedback|calibration|journals|preferences|archive-months|archive|bookmarks|card-badges|briefing|cross-links|hot-news)(?:\/|$)/,
    /^\/api\/site\/evobio(?:\/|$)/,
  ],
});
