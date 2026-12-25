/** Characters that a person does not see: control, zero width, text direction, and Unicode tags. */
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Co}\p{Cn}\u2028\u2029]/gu;
const ADDRESS = /[a-z][a-z\d+.-]*:\/\/\S*|www\.\S+|\S+@\S+/gi;

/**
 * One line of text that others wrote, without web and mail addresses. A bare name such as `ASP.NET`
 * stays, because it cannot be told apart from a domain.
 */
export function withoutAddresses(text: string): string {
  return text.replace(ADDRESS, '').replace(/\s+/g, ' ').trim();
}

/**
 * Text that others wrote, made ready for another agent to read. Text that a person cannot see is
 * dropped, because it can carry instructions that nobody would notice. The words themselves stay,
 * and can still try to instruct the reader.
 */
export function outsideText(text: string, maxLength: number): string {
  // Spaces first, so that a line break separates words instead of joining them.
  const clean = withoutAddresses(text.replace(/\s+/g, ' ').replace(INVISIBLE, ''));
  const characters = [...clean];
  return characters.length <= maxLength ? clean : `${characters.slice(0, maxLength - 1).join('')}…`;
}
