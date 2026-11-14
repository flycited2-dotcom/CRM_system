/** INN of a company (10 digits) or a person / entrepreneur (12 digits), with control digits checked. */
export function isValidInn(value: string): boolean {
  if (!/^\d{10}$|^\d{12}$/.test(value)) {
    return false;
  }

  const digits = value.split('').map(Number);
  const check = (weights: number[]) =>
    (weights.reduce((sum, weight, index) => sum + weight * digits[index], 0) % 11) % 10;

  if (digits.length === 10) {
    return check([2, 4, 10, 3, 5, 9, 4, 6, 8]) === digits[9];
  }

  return (
    check([7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === digits[10] &&
    check([3, 7, 2, 4, 10, 3, 5, 9, 4, 6, 8]) === digits[11]
  );
}
