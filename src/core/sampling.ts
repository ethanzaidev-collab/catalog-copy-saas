/**
 * How bad could it still be? The highest share of missed problems that is still plausible (95%, one-sided,
 * Clopper-Pearson) after reading `read` pieces of copy and finding something in `missed` of them.
 */
export function upperBound(missed: number, read: number): number {
  if (read === 0 || missed >= read) return 1;
  const atMost = (share: number) => {
    let term = (1 - share) ** read;
    let sum = term;
    for (let k = 1; k <= missed; k++) {
      term *= ((read - k + 1) / k) * (share / (1 - share));
      sum += term;
    }
    return sum;
  };
  let low = missed / read;
  let high = 1;
  for (let step = 0; step < 60; step++) {
    const middle = (low + high) / 2;
    if (atMost(middle) > 0.05) low = middle;
    else high = middle;
  }
  return high;
}
