export function firstPrice(prices: number[]): number {
  return prices[0] ?? NaN; // or check prices.length first
}
