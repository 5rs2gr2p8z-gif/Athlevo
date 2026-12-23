import "../../lib/server/environmentGuard.js"; // keeps each deployment on its own database (see file)
import { handleCors } from "../../lib/server/cors.js";
import { fuelStatusHandler } from "../../lib/server/fuelEndpoint.js";

/* Thin local/test entrypoint. Production traffic is rewritten to
 * /api/providers?action=fuel_status so this file is not a deployed
 * Vercel function (.vercelignore). */
export default async function handler(request, response) {
  if (handleCors(request, response)) return;
  return fuelStatusHandler(request, response);
}
