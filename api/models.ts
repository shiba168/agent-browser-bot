// Models available through Vercel AI Gateway.
import { json } from "../src/web.js";
import { listModels } from "../src/models.js";

export const GET = json(async () => ({ models: await listModels() }));
