// SPDX-License-Identifier: GPL-3.0-or-later
// services/youtube/service.ts — youtube.ts as a service of Pocket Hub:
//
//   pocket-hub service install github:pocket-nexus/applets/services/youtube
import { serve, type ServiceFactory } from "@pocketjs/service";
import { createYoutube } from "./youtube.ts";

const service: ServiceFactory = (context) => {
  const youtube = createYoutube(context);
  return {
    ...youtube,
    // for its own applet alone: it runs programs on this computer
    fetch: (request, { applet }) => (applet === context.app ? youtube.fetch(request) : Response.json({ error: `this service answers ${context.app} alone` }, { status: 403 })),
  };
};

export default service;
if (import.meta.main) await serve(service);
