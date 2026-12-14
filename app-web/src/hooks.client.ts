import { initSentry } from '#lib/sentry.ts';
import { followNewBuilds, reloadOnStaleBuild } from '#lib/stale-build.ts';

initSentry();
reloadOnStaleBuild();
followNewBuilds();

export { handleError } from '#lib/sentry.ts';
