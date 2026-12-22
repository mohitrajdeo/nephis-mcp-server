import { ThanatonClient } from "../src/client.js";

const apiKey = process.env.NEPHIS_API_KEY || "";
const client = new ThanatonClient({ apiKey });

async function main() {
  const results = {
    mnemonCatalog: await client.getMnemonMetricsCatalog(),
    mnemonBranches: await client.getMnemonBranchMetrics(),
    thanatonFleet: await client.getThanatonFleetMetrics(),
    thanatonProjects: await client.getThanatonFleetProjects(),
  };
  for (const [name, value] of Object.entries(results)) {
    const data = value as any;
    const summary = {
      fetched_at: data?.fetched_at,
      source: data?.source,
      count: data?.count,
      keys: Object.keys(data || {}).slice(0, 8),
    };
    console.log(name, JSON.stringify(summary));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
