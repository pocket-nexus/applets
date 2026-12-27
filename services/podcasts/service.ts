// SPDX-License-Identifier: GPL-3.0-or-later
// services/podcasts/service.ts — podcasts.ts as a service of Pocket Hub:
//
//   pocket-hub service install github:pocket-nexus/applets/services/podcasts
import { serve, type ServiceFactory } from "@pocketjs/service";
import { createPodcasts } from "./podcasts.ts";

const service: ServiceFactory = (context) => {
  const podcasts = createPodcasts(context);
  return {
    ...podcasts,
    // for its own applet alone: it fetches any address it is given
    fetch: (request, { applet }) => (applet === context.app ? podcasts.fetch(request) : Response.json({ error: `this service answers ${context.app} alone` }, { status: 403 })),
  };
};

export default service;
if (import.meta.main) await serve(service);
