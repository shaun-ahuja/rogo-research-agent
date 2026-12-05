import "dotenv/config";
import { createApp } from "./app.ts";
import { DEFAULT_REQUEST_TIMEOUT_MS } from "./execution.ts";

if (!process.env.ANTHROPIC_API_KEY) {
  console.error(
    "\nANTHROPIC_API_KEY is not set.\nCopy .env.example to .env and add your key, then run `npm run dev` again.\n",
  );
  process.exit(1);
}

const timeoutMs = Number(process.env.ROGO_REQUEST_TIMEOUT_MS ?? DEFAULT_REQUEST_TIMEOUT_MS);
if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
  throw new Error("ROGO_REQUEST_TIMEOUT_MS must be a positive integer in milliseconds, at most 2147483647.");
}
const app = createApp(undefined, timeoutMs);

const port = Number(process.env.PORT ?? 8787);
app.listen(port, () => {
  console.log(`Agent server listening on http://localhost:${port}`);
});
