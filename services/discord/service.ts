// SPDX-License-Identifier: GPL-3.0-or-later
// services/discord/service.ts — discord.ts as a service of Pocket Hub:
//
//   pocket-hub service install github:pocket-nexus/applets/services/discord
import { serve, type ServiceFactory } from "@pocketjs/service";
import { createDiscord } from "./discord.ts";

const service: ServiceFactory = (context) => {
  const discord = createDiscord(context);
  return {
    ...discord,
    // for its own applet alone: the bot writes as its owner
    fetch: (request, { applet }) => (applet === context.app ? discord.fetch(request) : Response.json({ error: `this service answers ${context.app} alone` }, { status: 403 })),
  };
};

export default service;
if (import.meta.main) await serve(service);
