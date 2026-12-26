// Scale out: one more app server instance.

import { appServer, AppServerConfigSchema } from "../components/appServer.ts";
import type { SimState } from "../simulation/state.ts";
import { findTarget } from "./targets.ts";
import { CHOICE_TUNING } from "./tuning.ts";
import type { Choice } from "./types.ts";

const target = (state: SimState) => findTarget(state, appServer.type, AppServerConfigSchema);

export const addAppServer: Choice = {
  id: "addAppServer",
  label: "Add an app server",
  description: "Run one more instance of the application, so more requests can be handled at once.",

  isAvailable(state) {
    const app = target(state);
    return app !== undefined && app.config.servers < CHOICE_TUNING.maxAppServers;
  },

  operations(state) {
    const app = target(state);
    if (app === undefined) return [];
    return [{ op: "setConfig", node: app.node.id, patch: { servers: app.config.servers + 1 } }];
  },

  notes: [
    "With more than one app server, sessions kept in memory break unless users always reach the same server. A shared session store fixes this.",
  ],
};
