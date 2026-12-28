// The backend of the site's modules, installed by the api and the worker when they start (site/modules/index.ts).
import type { ServerModule } from "@aihot/backend/modules";
import { evobioServerModule } from "../../modules/evobio/server.ts";

export const SERVER_MODULES: readonly ServerModule[] = [evobioServerModule];
