// Workers Paid usage rates in USD. The plan's included monthly allowance is account-wide,
// so this is the marginal cost of an app's traffic, not a bill.
const PRICING = { requestsPerMillion: 0.3, cpuMsPerMillion: 0.02 };

export function estimateCost({ requests = 0, cpuMs = 0 }) {
  const usd = (requests / 1e6) * PRICING.requestsPerMillion + (cpuMs / 1e6) * PRICING.cpuMsPerMillion;
  return Math.round(usd * 10000) / 10000;
}
