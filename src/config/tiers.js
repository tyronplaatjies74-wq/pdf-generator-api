// Edit these to change your plans. Prices are in South African rand per month.
// The amount customers are actually charged is set on the plan you create in Paystack,
// so keep priceZar here in step with it (it is what the pricing page displays).
export const TIERS = {
  free:     { label: 'Free',     monthlyQuota: 100,   requestsPerMinute: 10,  watermark: true,  priceZar: 0 },
  starter:  { label: 'Starter',  monthlyQuota: 2000,  requestsPerMinute: 60,  watermark: false, priceZar: 149 },
  pro:      { label: 'Pro',      monthlyQuota: 10000, requestsPerMinute: 180, watermark: false, priceZar: 449 },
  business: { label: 'Business', monthlyQuota: 50000, requestsPerMinute: 600, watermark: false, priceZar: 1299 },
};
