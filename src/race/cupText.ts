/** "1st", "2nd", "3rd", "4th", "11th": the cup texts' ordinal (the menu has its own for results; this one is DOM-free for the sim). */
export function ordinalWord(n: number): string {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}
