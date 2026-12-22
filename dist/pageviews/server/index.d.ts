import { HttpRouter } from 'effect/http';
/** The route that accepts page-view beacons at `path`, such as `/api/page-view`. */
export declare const pageViewRoute: (path: HttpRouter.PathInput) => import("effect/Layer").Layer<never, never, HttpRouter.HttpRouter>;
