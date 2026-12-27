// SPDX-License-Identifier: GPL-3.0-or-later
// What these services use of `@pocketjs/service`. Pocket Hub links the module
// into a service's package when it starts it, so it is no dependency here.
declare module "@pocketjs/service" {
  export interface ServiceContext {
    app: string;
    /** The service's own folder, kept across upgrades. */
    data: string;
    log(line: string): void;
  }
  export interface Service {
    fetch?(request: Request, from: { applet: string; device: string }): Response | Promise<Response>;
    stop?(): void | Promise<void>;
  }
  export type ServiceFactory = (context: ServiceContext) => Service | Promise<Service>;
  export function serve(service: Service | ServiceFactory): Promise<void>;
}
