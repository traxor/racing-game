/// <reference types="node" />
// Entry of the bundled accounts service (npm run build:accounts -> dist-accounts/accounts.mjs).
import { runAccountsCli } from "./main";

runAccountsCli().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(2);
});
