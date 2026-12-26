/** Digits of any script as 0 to 9: a Bengali answer to a question about an English source is still checked. */
const western = (text: string) =>
  text.replace(/\p{Nd}/gu, (digit) => {
    const code = digit.codePointAt(0)!;
    let zero = code;
    while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1)) && code - zero < 9) zero--;
    return String(code - zero);
  });

/** Numbers of three digits or more, without the marks that group them: 455,000 and 455.000 are the same. */
function figuresIn(text: string, spaces: boolean): string[] {
  const marks = spaces ? /(?<=\d)[.,'’\s\u00a0\u202f](?=\d{2,3}(?!\d))/g : /(?<=\d)[.,'’](?=\d{2,3}(?!\d))/g;
  return (
    western(text)
      .replace(marks, "")
      .match(/\d{3,}/g) ?? []
  ).map((figure) => figure.replace(/^0+(?=\d)/, ""));
}

/**
 * Whether every larger number in an answer stands somewhere in what the model was given. A short form of a round number
 * counts: "450k" for 450,000.
 */
export function figuresHold(answer: string, given: string[]): boolean {
  const all = given.join("\n");
  const known = new Set([...figuresIn(all, true), ...figuresIn(all, false)]);
  const holds = (figure: string) =>
    known.has(figure) || [...known].some((other) => other.startsWith(figure) && /^0+$/.test(other.slice(figure.length)));
  return [true, false].some((spaces) => figuresIn(answer, spaces).every(holds));
}
