import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Node reads NODE_EXTRA_CA_CERTS at process startup. The SDK itself never
// disables TLS verification; tests trust the private-CA Nephis nodes through
// this pinned bundle instead.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const caBundle = path.resolve(__dirname, "../../../configs/tls/nephis-ca-bundle.pem");
const npx = process.platform === "win32" ? "npx.cmd" : "npx";

const result = spawnSync(npx, ["tsx", "--test", ...process.argv.slice(2)], {
  stdio: "inherit",
  env: { ...process.env, NODE_EXTRA_CA_CERTS: caBundle },
  shell: process.platform === "win32",
});
if (result.error) {
  console.error(result.error);
}
process.exit(result.status ?? 1);
